import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { GraphData } from '@/graph/types'
import { FOREST_RING } from '@/graph/forest'
import { mountCanvasGraph, pointer, screenOf, VIEW, type Mounted } from './testing/canvas-graph-harness'
import { pick } from '@/graph/pick'

// The real pick, counted, so the hover tests can see how often it runs.
vi.mock('@/graph/pick', async importOriginal => {
  const real = await importOriginal<typeof import('@/graph/pick')>()
  return { ...real, pick: vi.fn(real.pick) }
})

const fire: GraphData = {
  nodes: [
    { id: 'fire', word: 'fire', relationType: 'central', val: 8, order: 0 },
    { id: 'blaze', word: 'blaze', relationType: 'synonym', val: 4, rarity: 'common', order: 1 },
    { id: 'flame', word: 'flame', relationType: 'synonym', val: 4, rarity: 'rare', order: 1 },
    { id: 'ember', word: 'ember', relationType: 'synonym', val: 4, rarity: 'common', order: 1 },
  ],
  links: [
    { source: 'fire', target: 'blaze', relationType: 'synonym', order: 1 },
    { source: 'fire', target: 'flame', relationType: 'synonym', order: 1 },
    { source: 'fire', target: 'ember', relationType: 'synonym', order: 1 },
  ],
}

let m: Mounted | null = null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  m?.el.remove()
  m = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('mf-canvas-graph start', () => {
  // Rule: the first picture shows the central word at the centre of the view,
  // with every shown word in view, drawn from a layout built with the forest ring.
  it('builds the layout with the forest ring, feeds it the graph and starts with the central word in the middle', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    expect(m.layout.options?.ring).toEqual(FOREST_RING)
    expect(m.layout.setGraphCalls).toBe(1)
    const centre = screenOf(m.el, 'fire')
    expect(centre.x).toBeCloseTo(VIEW.width / 2, 3)
    expect(centre.y).toBeCloseTo(VIEW.height / 2, 3)
    for (const id of ['blaze', 'flame', 'ember']) {
      const p = screenOf(m.el, id)
      expect(p.x).toBeGreaterThan(0)
      expect(p.x).toBeLessThan(VIEW.width)
      expect(p.y).toBeGreaterThan(0)
      expect(p.y).toBeLessThan(VIEW.height)
    }
    expect(m.drawn.texts).toContain('fire')
  })
})

// Rule: a frame is asked for only while something moves; a resting graph asks
// for none, and any number of changes before a frame ask for one.
describe('Rest-When-Settled', () => {
  it('asks for no frame once the layout has settled, however long it sits', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    expect(m.frames.pending).toBe(0)
    const asked = m.frames.requested
    vi.advanceTimersByTime(5000)
    expect(m.frames.requested).toBe(asked)
  })

  it('runs one frame per layout step, draws once after the last, then rests', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 6, settle: false })
    const ran = m.frames.runUntilIdle()
    expect(m.layout.ticks).toBe(6)
    expect(ran).toBe(6)
    expect(m.frames.pending).toBe(0)
  })

  it('answers a burst of changes with one frame, then rests again', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const asked = m.frames.requested
    const draws = m.drawn.draws
    m.el.hiddenRarities = new Set(['rare'])
    m.el.forestSelectedId = 'x'
    m.el.viewportWidth = 500
    await m.el.updateComplete
    expect(m.frames.requested).toBe(asked + 1)
    m.frames.runUntilIdle()
    expect(m.drawn.draws).toBe(draws + 1)
    expect(m.el.__test_frame!.nodes.map(n => n.id)).not.toContain('flame')
    expect(m.frames.pending).toBe(0)
  })

  it('keeps asking while a direction key is held, and rests once it is let go', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.stage.focus()
    m.stage.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }))
    m.frames.run(5)
    expect(m.frames.pending).toBe(1)
    const before = screenOf(m.el, 'blaze')
    m.stage.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }))
    m.frames.runUntilIdle()
    expect(m.frames.pending).toBe(0)
    // Moving forward spreads the words away from the centre.
    expect(Math.abs(screenOf(m.el, 'blaze').x - VIEW.width / 2)).toBeGreaterThanOrEqual(Math.abs(before.x - VIEW.width / 2))
  })
})

// Rule: however many times the pointer moves between two frames, hover is
// picked once, at the latest point, in the next frame.
describe('Hover-Once-A-Frame', () => {
  it('picks once per frame for a burst of moves, at the last point', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const target = screenOf(m.el, 'blaze')
    vi.mocked(pick).mockClear()
    for (let i = 0; i < 12; i++) pointer(m.stage, 'pointermove', 10 + i, 10 + i)
    pointer(m.stage, 'pointermove', target.x, target.y)
    expect(pick).not.toHaveBeenCalled()
    expect(m.frames.pending).toBe(1)
    m.frames.runUntilIdle()
    expect(pick).toHaveBeenCalledTimes(1)
    expect(vi.mocked(pick).mock.calls[0].slice(1, 3)).toEqual([target.x, target.y])
    expect(m.stage.style.cursor).toBe('pointer')
  })

  it('picks once when the graph changes under a still pointer, not once per frame of the layout settling', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 8 })
    pointer(m.stage, 'pointermove', 5, 5)
    m.frames.runUntilIdle()
    vi.mocked(pick).mockClear()
    m.el.graphData = { nodes: [...fire.nodes, { id: 'spark', word: 'spark', relationType: 'synonym', val: 2, order: 1 }], links: fire.links }
    await m.el.updateComplete
    expect(m.frames.runUntilIdle()).toBeGreaterThan(5)
    expect(pick).toHaveBeenCalledTimes(1)
    expect(m.stage.style.cursor).toBe('')
  })
})
