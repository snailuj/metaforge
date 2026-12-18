import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import type { GraphData } from '@/graph/types'
import { FOREST_FADE_MS, FOREST_RING } from '@/graph/forest'
import { fakeLayout, mountCanvasGraph, pointer, recordingContext, screenOf, tapAt, VIEW, type Mounted } from './testing/canvas-graph-harness'
import { pick } from '@/graph/pick'
import { MOTION_EASE_MS, MOTION_QUIET_MS, SPARK_MS, type FrameInput } from '@/graph/frame'
import { BLOOM_MS, LABEL_FROM, WAVE_GAP_MS, WAVE_SPAN_MS } from '@/graph/bloom'
import { besideHome, FLYBY_TURN } from './mf-force-graph'
import type { DrawNode } from '@/graph/frame'
import { mulberry32 } from '@/lib/random'

vi.mock('@/lib/strings', () => ({
  onStringsLoaded: () => () => {},
  getString: (id: string, args?: Record<string, string>) => (id === 'graph-return' ? `Return to ${args?.word}` : id),
}))

// The real pick, counted, so the hover tests can see how often it runs.
vi.mock('@/graph/pick', async importOriginal => {
  const real = await importOriginal<typeof import('@/graph/pick')>()
  return { ...real, pick: vi.fn(real.pick) }
})

// The real buildFrame, with what each call was given, as it was at the call.
const built = vi.hoisted(() => [] as Array<{ input: object; ghostFades: unknown }>)
vi.mock('@/graph/frame', async importOriginal => {
  const real = await importOriginal<typeof import('@/graph/frame')>()
  return {
    ...real,
    buildFrame: (input: Parameters<typeof real.buildFrame>[0]) => {
      built.push({ input, ghostFades: input.ghostFades })
      return real.buildFrame(input)
    },
  }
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

/** The opening fly-by, and any later one, has landed well within this, ms. */
const FLYBY_LANDS_MS = 4000
/** A drag's turn has coasted to rest well within this, ms. */
const COAST_RESTS_MS = 1500

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  m?.el.remove()
  m = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('mf-force-graph start', () => {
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

  it('runs a frame per layout step, draws on while the opening fly-by glides, then rests', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 6, settle: false })
    m.frames.run(6)
    expect(m.layout.ticks).toBe(6)
    // The layout is still; only the fly-by keeps the loop going.
    expect(m.el.__test_gliding).toBe(true)
    expect(m.frames.pending).toBe(1)
    const ran = m.frames.runUntilIdle()
    expect(m.layout.ticks).toBe(6)
    expect(m.el.__test_gliding).toBe(false)
    // A glide is over in a few seconds, not left running.
    expect(ran * 16).toBeLessThan(FLYBY_LANDS_MS)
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

/** blaze looked up: blaze is the central word now, and fire one of its words. */
const blazeGraph: GraphData = {
  nodes: [
    { id: 'blaze', word: 'blaze', relationType: 'central', val: 8, order: 0 },
    { id: 'fire', word: 'fire', relationType: 'synonym', val: 4, rarity: 'common', order: 1 },
    { id: 'glare', word: 'glare', relationType: 'synonym', val: 4, rarity: 'common', order: 1 },
  ],
  links: [
    { source: 'blaze', target: 'fire', relationType: 'synonym', order: 1 },
    { source: 'blaze', target: 'glare', relationType: 'synonym', order: 1 },
  ],
}

function events(el: EventTarget, ...names: string[]) {
  const seen: Array<[string, unknown]> = []
  for (const name of names) el.addEventListener(name, e => seen.push([name, (e as CustomEvent).detail]))
  return seen
}

const atCentre = (el: Mounted['el'], id: string) => {
  const p = screenOf(el, id)
  return Math.hypot(p.x - VIEW.width / 2, p.y - VIEW.height / 2) < 0.5
}

// Rule: a double click on a word sends today's navigate, and once the app has
// rebuilt the graph round that word the camera flies to it.
describe('Navigate-Then-Fly', () => {
  it('sends mf-node-navigate for a double click, then flies to the word once it is the central word', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const seen = events(m.el, 'mf-node-navigate', 'mf-node-select')
    const at = screenOf(m.el, 'blaze')
    tapAt(m.stage, at.x, at.y)
    tapAt(m.stage, at.x, at.y)
    vi.advanceTimersByTime(400)
    expect(seen).toEqual([['mf-node-navigate', fire.nodes[1]]])

    m.el.graphData = blazeGraph
    await m.el.updateComplete
    m.frames.run(3)
    expect(atCentre(m.el, 'blaze')).toBe(false) // still flying
    expect(m.frames.runUntilIdle()).toBeGreaterThan(20)
    expect(atCentre(m.el, 'blaze')).toBe(true)
  })

  it('cuts straight to the word under reduced motion', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }))
    m = await mountCanvasGraph({ graphData: fire })
    m.el.graphData = blazeGraph
    await m.el.updateComplete
    m.frames.run(1)
    expect(atCentre(m.el, 'blaze')).toBe(true)
    vi.unstubAllGlobals()
  })
})

// Rule: a real button, named for the central word, flies the camera back to it
// from anywhere; pressing it again ends in the same place.
describe('Return-To-Word', () => {
  const button = (el: Mounted['el']) => el.shadowRoot!.querySelector<HTMLButtonElement>('button.return')

  it('is a named button in the tab order once the graph is ready, and not before', async () => {
    let build: (() => void) | null = null
    const built = new Promise<void>(resolve => { build = resolve })
    const layout = fakeLayout()
    m = await mountCanvasGraph({ graphData: fire }, { waitForLayout: false, createLayout: async () => { await built; return layout } })
    expect(button(m.el)).toBeNull()
    build!()
    await m.el.__test_ready
    await m.el.updateComplete
    const b = button(m.el)!
    expect(b.type).toBe('button')
    expect(b.textContent!.trim()).toBe('Return to fire')
    expect(b.disabled).toBe(false)
    expect(b.tabIndex).toBe(0)
  })

  it('has no button while there is no central word', async () => {
    m = await mountCanvasGraph({ graphData: { nodes: [], links: [] } })
    expect(button(m.el)).toBeNull()
  })

  it('flies back to the central word after free flight, and a second press ends in the same place', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    pointer(m.stage, 'pointerdown', 400, 300)
    pointer(m.stage, 'pointermove', 600, 380, 'mouse', { buttons: 1, shiftKey: true })
    pointer(m.stage, 'pointerup', 600, 380)
    m.frames.runUntilIdle()
    expect(atCentre(m.el, 'fire')).toBe(false)
    button(m.el)!.click()
    m.frames.run(2)
    button(m.el)!.click()
    m.frames.runUntilIdle()
    expect(atCentre(m.el, 'fire')).toBe(true)
    const once = m.el.__test_frame!.nodes.map(n => [n.id, Math.round(n.x), Math.round(n.y)])
    button(m.el)!.click()
    m.frames.runUntilIdle()
    expect(m.el.__test_frame!.nodes.map(n => [n.id, Math.round(n.x), Math.round(n.y)])).toEqual(once)
  })
})

const sizeOf = (el: Mounted['el'], id: string) => el.__test_frame!.nodes.find(n => n.id === id)!.radius

/** A drag of `steps` random moves from (x, y), released where it ends. Frames run after each move. */
function randomDrag(mounted: Mounted, rand: () => number, kind: 'mouse' | 'touch' | 'pen', steps: number, extra: PointerEventInit = {}) {
  let x = 200 + 400 * rand()
  let y = 150 + 300 * rand()
  pointer(mounted.stage, 'pointerdown', x, y, kind, extra)
  for (let k = 0; k < steps; k++) {
    x += (k === 0 ? 30 : 0) + 80 * (rand() - 0.5)
    y += 80 * (rand() - 0.5)
    pointer(mounted.stage, 'pointermove', x, y, kind, { buttons: 1, ...extra })
    mounted.frames.runUntilIdle()
  }
  pointer(mounted.stage, 'pointerup', x, y, kind, extra)
  mounted.frames.runUntilIdle()
}

// Rule: a drag turns the graph round the pivot word, so that word keeps its
// screen point and size while the rest of the graph turns; Shift and a mouse or
// pen drag turns the camera in place instead.
describe('Drag-Turns-Round-The-Word', () => {
  it('keeps the central word at the same screen point and size through many random drags, and turns the rest', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const rand = mulberry32(0xd4a6)
    const kinds = ['mouse', 'touch', 'pen'] as const
    const start = screenOf(m.el, 'fire')
    const size = sizeOf(m.el, 'fire')
    let turned = 0
    for (let i = 0; i < 30; i++) {
      const before = screenOf(m.el, 'blaze')
      randomDrag(m, rand, kinds[i % 3], 6)
      const after = screenOf(m.el, 'fire')
      expect(after.x).toBeCloseTo(start.x, 6)
      expect(after.y).toBeCloseTo(start.y, 6)
      expect(sizeOf(m.el, 'fire')).toBeCloseTo(size, 6)
      const blaze = m.el.__test_frame!.nodes.find(n => n.id === 'blaze')
      if (!blaze || Math.hypot(blaze.x - before.x, blaze.y - before.y) > 1) turned++
    }
    expect(turned).toBeGreaterThan(20)
  })

  it('a drag to the right turns the graph like a turntable whose near side follows the pointer', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    // blaze sits level with fire, to its right, in the z = 0 plane: as the near side swings right it
    // swings away, so it draws smaller and nearer the middle.
    const before = { ...screenOf(m.el, 'blaze'), size: sizeOf(m.el, 'blaze') }
    expect(before.x).toBeGreaterThan(VIEW.width / 2 + 10)
    pointer(m.stage, 'pointerdown', 300, 300)
    pointer(m.stage, 'pointermove', 340, 300, 'mouse', { buttons: 1 })
    m.frames.runUntilIdle()
    expect(sizeOf(m.el, 'blaze')).toBeLessThan(before.size)
    expect(screenOf(m.el, 'blaze').x).toBeLessThan(before.x - 1)
  })

  it('a Shift drag with a mouse or pen turns the camera in place, so the central word follows the pointer off its point', async () => {
    for (const kind of ['mouse', 'pen'] as const) {
      m?.el.remove()
      m = await mountCanvasGraph({ graphData: fire })
      const start = screenOf(m.el, 'fire')
      pointer(m.stage, 'pointerdown', 300, 300, kind, { shiftKey: true })
      pointer(m.stage, 'pointermove', 400, 300, kind, { buttons: 1, shiftKey: true })
      pointer(m.stage, 'pointerup', 400, 300, kind, { shiftKey: true })
      m.frames.runUntilIdle()
      // One pixel's turn per pixel at the centre of the view: the word moves with the pointer, give or take perspective.
      expect(screenOf(m.el, 'fire').x - start.x).toBeGreaterThan(98)
      expect(screenOf(m.el, 'fire').x - start.x).toBeLessThan(103)
      expect(screenOf(m.el, 'fire').y).toBeCloseTo(start.y, 6)
    }
  })
})

/** The word a drag turns round: it holds its screen point and size through random drags, and `other` moves. */
function expectPivot(mounted: Mounted, id: string, other: string, seed: number) {
  const rand = mulberry32(seed)
  const start = screenOf(mounted.el, id)
  const size = sizeOf(mounted.el, id)
  const otherStart = screenOf(mounted.el, other)
  for (let i = 0; i < 8; i++) {
    randomDrag(mounted, rand, i % 2 ? 'touch' : 'mouse', 5)
    expect(screenOf(mounted.el, id).x).toBeCloseTo(start.x, 6)
    expect(screenOf(mounted.el, id).y).toBeCloseTo(start.y, 6)
    expect(sizeOf(mounted.el, id)).toBeCloseTo(size, 6)
  }
  const moved = mounted.el.__test_frame!.nodes.find(n => n.id === other)
  expect(!moved || Math.hypot(moved.x - otherStart.x, moved.y - otherStart.y) > 1).toBe(true)
}

// Rule: the word a drag turns round is the word the camera last flew to: the
// central word at first, after Return and after a re-centre, and the word
// focusNode flew to after that. Its place is read at each move.
describe('Pivot-Is-The-Word-Flown-To', () => {
  it('after focusNode, a drag turns round that word', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    expect(m.el.focusNode('blaze')).toBe(true)
    m.frames.runUntilIdle()
    expect(atCentre(m.el, 'blaze')).toBe(true)
    expectPivot(m, 'blaze', 'fire', 0x1)
  })

  it('a focusNode that waited for the layout turns round its word once the layout is built', async () => {
    let build: () => void = () => {}
    const gate = new Promise<void>(resolve => { build = resolve })
    m = await mountCanvasGraph({ graphData: fire }, { gate })
    expect(m.el.focusNode('ember')).toBe(true)
    build()
    await m.el.__test_ready
    await m.el.updateComplete
    m.frames.settle()
    expectPivot(m, 'ember', 'fire', 0x2)
  })

  it('Return to word turns round the central word again', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.focusNode('blaze')
    m.frames.runUntilIdle()
    m.el.shadowRoot!.querySelector<HTMLButtonElement>('button.return')!.click()
    m.frames.runUntilIdle()
    expectPivot(m, 'fire', 'blaze', 0x3)
  })

  it('a new central word is the pivot, even while the word flown to before is still in the graph', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.focusNode('ember')
    m.frames.runUntilIdle()
    m.el.graphData = {
      nodes: [
        { id: 'blaze', word: 'blaze', relationType: 'central', val: 8, order: 0 },
        { id: 'ember', word: 'ember', relationType: 'synonym', val: 4, rarity: 'common', order: 1 },
        { id: 'fire', word: 'fire', relationType: 'synonym', val: 4, rarity: 'common', order: 1 },
      ],
      links: [
        { source: 'blaze', target: 'ember', relationType: 'synonym', order: 1 },
        { source: 'blaze', target: 'fire', relationType: 'synonym', order: 1 },
      ],
    }
    await m.el.updateComplete
    m.frames.settle()
    expectPivot(m, 'blaze', 'ember', 0x4)
  })

  it('reads the pivot where it is at each move, so a word the physics moved still holds still under a drag', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.focusNode('blaze')
    m.frames.runUntilIdle()
    // The physics carries blaze off the place it was flown to.
    const i = m.layout.indexOf('blaze')
    const p = m.layout.positions() as Float32Array
    p[3 * i] += 12
    p[3 * i + 1] -= 9
    m.el.viewportWidth = m.el.viewportWidth + 1
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(atCentre(m.el, 'blaze')).toBe(false)
    expectPivot(m, 'blaze', 'fire', 0x5)
  })
})

// Rule: a drag always turns round a word that is in the graph, or turns nothing:
// a pivot that has left the graph gives way to the central word, and with no word
// placed a drag changes nothing. Each is logged once, not once per move.
describe('Pivot-Falls-Back', () => {
  const logged = (spy: ReturnType<typeof vi.spyOn>, text: string) => spy.mock.calls.filter(c => String(c[0]).includes(text))

  it('turns round the central word once the pivot word has left the graph, and logs the change once', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.focusNode('ember')
    m.frames.runUntilIdle()
    m.el.graphData = { nodes: fire.nodes.filter(n => n.id !== 'ember'), links: fire.links.filter(l => l.target !== 'ember') }
    await m.el.updateComplete
    m.frames.settle()
    expect(m.layout.indexOf('ember')).toBe(-1)
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    expectPivot(m, 'fire', 'blaze', 0x6)
    const fell = logged(debug, 'left the graph')
    expect(fell).toHaveLength(1)
    expect(fell[0][1]).toEqual({ gone: 'ember', id: 'fire' })
  })

  it('turns round the central word while the pivot word is hidden by a filter, and round the pivot again once it shows', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.focusNode('flame')
    m.frames.runUntilIdle()
    m.el.hiddenRarities = new Set(['rare'])
    await m.el.updateComplete
    m.frames.runUntilIdle()
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    expectPivot(m, 'fire', 'blaze', 0x7)
    expect(logged(debug, 'hidden')).toHaveLength(1)
    expect(logged(debug, 'left the graph')).toHaveLength(0)
    m.el.hiddenRarities = new Set()
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expectPivot(m, 'flame', 'fire', 0x8)
  })

  it('turns round the central word while the word flown to has no place yet, keeps it as the pivot, and logs once', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.graphData = {
      nodes: [...fire.nodes, { id: 'spark', word: 'spark', relationType: 'synonym', val: 4, rarity: 'common', order: 1 }],
      links: [...fire.links, { source: 'fire', target: 'spark', relationType: 'synonym', order: 1 }],
    }
    // Flown to before the layout has been given the new graph.
    expect(m.el.focusNode('spark')).toBe(true)
    expect(m.layout.indexOf('spark')).toBe(-1)
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const start = screenOf(m.el, 'fire')
    pointer(m.stage, 'pointerdown', 300, 300)
    for (let i = 1; i <= 6; i++) pointer(m.stage, 'pointermove', 300 + 15 * i, 300 + 4 * i, 'mouse', { buttons: 1 })
    pointer(m.stage, 'pointerup', 390, 324)
    m.frames.runUntilIdle()
    expect(m.layout.indexOf('spark')).toBe(-1)
    expect(screenOf(m.el, 'fire').x).toBeCloseTo(start.x, 6)
    expect(screenOf(m.el, 'fire').y).toBeCloseTo(start.y, 6)
    expect(logged(debug, 'not placed yet')).toHaveLength(1)
    expect(logged(debug, 'left the graph')).toHaveLength(0)
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(m.layout.indexOf('spark')).toBeGreaterThanOrEqual(0)
    expectPivot(m, 'spark', 'fire', 0x9)
  })

  it('with no word placed yet, a drag changes nothing, asks for no frame, and logs once', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { gate: new Promise(() => {}) })
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const asked = m.frames.requested
    pointer(m.stage, 'pointerdown', 300, 300)
    for (let i = 1; i <= 10; i++) pointer(m.stage, 'pointermove', 300 + 20 * i, 300 + 5 * i, 'mouse', { buttons: 1 })
    pointer(m.stage, 'pointerup', 500, 350)
    expect(m.frames.requested).toBe(asked)
    expect(logged(debug, 'no word placed')).toHaveLength(1)
  })
})

// Rule: a physics module that will not load is logged and reaches the caller as
// mf-graph-error; the element asks for no frames and shows no controls after it.
describe('Load-Failure-Reaches-The-Caller', () => {
  it('logs the failure, sends mf-graph-error and stays still', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cause = new Error('wasm missing')
    const seen: unknown[] = []
    document.addEventListener('mf-graph-error', e => seen.push((e as CustomEvent).detail), { once: true })
    m = await mountCanvasGraph({ graphData: fire }, { createLayout: async () => { throw cause } })
    expect(error).toHaveBeenCalled()
    expect(seen).toEqual([{ error: cause }])
    expect(m.el.shadowRoot!.querySelector('button.return')).toBeNull()
    m.el.forestSelectedId = 'z'
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(m.el.__test_frame?.nodes ?? []).toEqual([])
  })
})

// Rule: a late web font makes measured widths stale, so labels are placed and
// drawn again; nothing else asks for that frame.
describe('Late-Font-Redraws', () => {
  it('draws once more when the fonts finish loading', async () => {
    const fonts = new EventTarget()
    m = await mountCanvasGraph({ graphData: fire }, { fonts })
    const draws = m.drawn.draws
    fonts.dispatchEvent(new Event('loadingdone'))
    expect(m.frames.pending).toBe(1)
    m.frames.runUntilIdle()
    expect(m.drawn.draws).toBe(draws + 1)
  })
})

// Rule: while a tap waits out the double-click window, its word carries the
// pressed ring; the ring goes when the wait ends.
describe('Pressed-Ring', () => {
  it('rings the tapped word during the wait, and not after', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const at = screenOf(m.el, 'flame')
    tapAt(m.stage, at.x, at.y)
    m.frames.runUntilIdle()
    expect(m.el.__test_frame!.nodes.filter(n => n.pressed).map(n => n.id)).toEqual(['flame'])
    vi.advanceTimersByTime(300)
    m.frames.runUntilIdle()
    expect(m.el.__test_frame!.nodes.some(n => n.pressed)).toBe(false)
  })
})

// Rule: a fingertip may miss a word by 22 CSS pixels; a mouse may not miss it.
describe('Touch-Slop', () => {
  it('selects a word a tap lands beside, but not a click in the same place', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const seen = events(m.el, 'mf-node-select')
    const at = screenOf(m.el, 'flame')
    const r = m.el.__test_frame!.nodes.find(n => n.id === 'flame')!.radius
    const beside = { x: at.x, y: at.y + r + 12 }
    // Clear of any label too, so only the slop can reach the word.
    expect(m.el.__test_frame!.nodes.every(n => !n.labelBox || beside.y < n.labelBox.y || beside.y > n.labelBox.y + n.labelBox.h || beside.x < n.labelBox.x || beside.x > n.labelBox.x + n.labelBox.w)).toBe(true)
    tapAt(m.stage, beside.x, beside.y, 'mouse')
    vi.advanceTimersByTime(300)
    expect(seen).toEqual([])
    tapAt(m.stage, beside.x, beside.y, 'touch')
    vi.advanceTimersByTime(300)
    expect(seen.map(([, d]) => (d as { id: string }).id)).toEqual(['flame'])
  })

  it('copies a word, not its id, on a long press', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    const graph: GraphData = {
      nodes: fire.nodes.map(n => (n.id === 'ember' ? { ...n, id: 'syn:ember' } : n)),
      links: fire.links.map(l => (l.target === 'ember' ? { ...l, target: 'syn:ember' } : l)),
    }
    m = await mountCanvasGraph({ graphData: graph })
    const seen = events(m.el, 'mf-node-copy')
    const at = screenOf(m.el, 'syn:ember')
    pointer(m.stage, 'pointerdown', at.x, at.y, 'touch')
    vi.advanceTimersByTime(600)
    pointer(m.stage, 'pointerup', at.x, at.y, 'touch')
    expect(seen).toEqual([['mf-node-copy', { word: 'ember' }]])
    vi.unstubAllGlobals()
  })
})

// Rule: the canvas takes the stage's size and the screen's pixel ratio, and the
// view follows a resize.
describe('Resize', () => {
  it('sizes the canvas to the stage at the screen pixel ratio, and re-centres on a resize', async () => {
    let fire_: (() => void) | null = null
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { fire_ = cb } observe() {} disconnect() {} })
    m = await mountCanvasGraph({ graphData: fire }, { deps: { pixelRatio: () => 2 } })
    const canvas = m.stage.querySelector('canvas')!
    expect([canvas.width, canvas.height]).toEqual([1600, 1200])
    Object.defineProperty(m.stage, 'clientWidth', { value: 400, configurable: true })
    Object.defineProperty(m.stage, 'clientHeight', { value: 300, configurable: true })
    fire_!()
    m.frames.runUntilIdle()
    expect([canvas.width, canvas.height, canvas.style.width]).toEqual([800, 600, '400px'])
    const c = screenOf(m.el, 'fire')
    expect([Math.round(c.x), Math.round(c.y)]).toEqual([200, 150])
    vi.unstubAllGlobals()
  })
})

// Rule: draw work per frame feeds the quality steps; slow drawing steps the
// glow down. The frame-time report is silent unless the timing flag is on.
describe('Quality-And-Timing', () => {
  it('steps the glow down after a window of slow draws', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 80, onDraw: clock => { clock.t += 40 } })
    expect(m.el.__test_frame!.glow).toBe('sprite')
  })

  // Rule: the canvas never rests blank. A rung that lowers the pixel ratio
  // resizes the canvas, which clears it, so a picture is drawn after it.
  it('draws again after a rung change resizes the canvas on the last frame before rest', async () => {
    // Two slow windows of 60 step down twice; the second step caps the ratio at 2,
    // on the 120th frame, which is the layout's last.
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 120, deps: { pixelRatio: () => 3 }, onDraw: clock => { clock.t += 40 } })
    const canvas = m.stage.querySelector('canvas')!
    expect(canvas.width).toBe(VIEW.width * 2)
    expect(m.frames.pending).toBe(0)
    expect(m.drawn.sinceWipe).toBeGreaterThan(0)
  })

  // Rule: the lowest rung drops the glow only while the picture moves; the
  // picture left on screen at rest has its glow, drawn the cheaper way.
  it('at the rung with no glow, draws the resting picture with sprite glow, and moving ones with none', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 200, onDraw: clock => { clock.t += 40 } })
    expect(m.frames.pending).toBe(0)
    expect(m.el.__test_frame!.glow).toBe('sprite')
    m.stage.focus()
    m.stage.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }))
    m.frames.run(2)
    expect(m.el.__test_frame!.glow).toBe('off')
    m.stage.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }))
    m.frames.settle()
    expect(m.frames.pending).toBe(0)
    expect(m.el.__test_frame!.glow).toBe('sprite')
  })

  it('keeps full glow while draws are quick', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 80 })
    expect(m.el.__test_frame!.glow).toBe('full')
  })

  it('reports frame times only with the timing flag on', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 320 })
    expect(debug.mock.calls.some(c => String(c[0]).startsWith('[timing]'))).toBe(false)
    m.el.remove()
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 320, deps: { timing: true } })
    expect(debug.mock.calls.some(c => String(c[0]).startsWith('[timing]'))).toBe(true)
  })
})

/** Live listeners per target, from every add and remove while it is installed. */
function listenerLedger() {
  const ids = new WeakMap<object, number>()
  let next = 0
  const idOf = (f: object) => {
    let i = ids.get(f)
    if (i === undefined) ids.set(f, (i = next++))
    return i
  }
  const capture = (o: unknown) => (typeof o === 'boolean' ? o : !!(o as AddEventListenerOptions | undefined)?.capture)
  const live = new Map<EventTarget, Set<string>>()
  // The test window carries its own copies of the methods, so it is wrapped apart.
  const wrap = (owner: EventTarget, self: (t: EventTarget) => EventTarget) => {
    const add = owner.addEventListener
    const remove = owner.removeEventListener
    vi.spyOn(owner, 'addEventListener').mockImplementation(function (this: EventTarget, type, l, o) {
      const t = self(this)
      if (l) {
        const set = live.get(t) ?? new Set()
        set.add(`${type}|${idOf(l)}|${capture(o)}`)
        live.set(t, set)
      }
      return add.call(this, type, l, o)
    })
    vi.spyOn(owner, 'removeEventListener').mockImplementation(function (this: EventTarget, type, l, o) {
      if (l) live.get(self(this))?.delete(`${type}|${idOf(l)}|${capture(o)}`)
      return remove.call(this, type, l, o)
    })
  }
  // Elements and plain targets may inherit the methods from different classes.
  const owner = (t: object) => {
    let p = Object.getPrototypeOf(t)
    while (p && !Object.prototype.hasOwnProperty.call(p, 'addEventListener')) p = Object.getPrototypeOf(p)
    return p as EventTarget
  }
  for (const o of new Set([owner(document.createElement('div')), owner(new EventTarget())])) wrap(o, t => t)
  wrap(win(), () => win())
  return { count: (t: EventTarget) => live.get(t)?.size ?? 0 }
}

/** The window the input listens on: the document's, which need not be the test global. */
const win = () => document.defaultView!

/** A ResizeObserver that counts what is observed and left. */
function observerLedger() {
  const seen = { made: 0, observing: 0 }
  vi.stubGlobal('ResizeObserver', class {
    constructor() { seen.made++ }
    observe() { seen.observing++ }
    disconnect() { seen.observing = 0 }
  })
  return seen
}

/** A forest snapshot that has landed: it schedules the framing flights. */
const landedForest = () => ({
  byNodeId: new Map(),
  nodeIdByForestId: new Map(),
  forest: { source: 'fire', endpoints: [], info: new Map(), nodes: [], links: [] },
})

// Rule: everything the element sets up when it is added (listeners, observer,
// canvas, frames, timers, the layout) is undone when it is removed, and set up
// again when it is added back; an element removed before it first renders sets
// up nothing.
describe('Setup-And-Teardown', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('undoes everything on removal mid-flight with a framing timer pending', async () => {
    const listeners = listenerLedger()
    const observer = observerLedger()
    const fonts = new EventTarget()
    m = await mountCanvasGraph({ graphData: fire }, { fonts })
    // Set up as expected, so the counts below cannot pass on nothing.
    expect(listeners.count(win())).toBeGreaterThan(0)
    expect(listeners.count(m.stage)).toBeGreaterThan(0)
    expect(listeners.count(fonts)).toBe(1)
    expect(observer.observing).toBe(1)
    m.el.forest = landedForest() as never
    await m.el.updateComplete
    m.el.focusNode('blaze')
    m.frames.run(2)
    expect(m.frames.pending).toBe(1)
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    const seen = events(m.el, 'mf-node-select', 'mf-forest-select')
    expect(m.el.__test_layout).toBe(m.layout)
    m.el.remove()
    expect(m.el.__test_layout).toBeNull()
    expect(m.frames.pending).toBe(0)
    expect(m.stage.querySelector('canvas')).toBeNull()
    expect(listeners.count(win())).toBe(0)
    expect(listeners.count(m.stage)).toBe(0)
    expect(listeners.count(fonts)).toBe(0)
    expect(observer.observing).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    // Input is gone: keys and taps do nothing.
    const asked = m.frames.requested
    m.stage.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }))
    tapAt(m.stage, 400, 300)
    vi.advanceTimersByTime(1000)
    expect(m.frames.requested).toBe(asked)
    expect(seen).toEqual([])
  })

  it('drops a layout that arrives after removal, and logs a load that fails after removal', async () => {
    let build: ((l: ReturnType<typeof fakeLayout>) => void) | null = null
    const late = fakeLayout()
    m = await mountCanvasGraph({ graphData: fire }, { waitForLayout: false, createLayout: () => new Promise(resolve => { build = resolve }) })
    const asked = m.frames.requested
    m.el.remove()
    build!(late)
    await m.el.__test_ready
    expect(late.setGraphCalls).toBe(0)
    expect(late.ticks).toBe(0)
    expect(m.el.__test_layout).toBeNull()
    expect(m.frames.pending).toBe(0)
    expect(m.frames.requested).toBe(asked)

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failed: unknown[] = []
    let refuse: ((e: Error) => void) | null = null
    const m2 = await mountCanvasGraph({ graphData: fire }, { waitForLayout: false, createLayout: () => new Promise((_, reject) => { refuse = reject }) })
    m2.el.addEventListener('mf-graph-error', e => failed.push(e))
    m2.el.remove()
    refuse!(new Error('wasm missing'))
    await m2.el.__test_ready
    expect(error).toHaveBeenCalled()
    expect(failed).toEqual([])
  })

  it('works again when removed and added back, with one set of listeners', async () => {
    const listeners = listenerLedger()
    const observer = observerLedger()
    m = await mountCanvasGraph({ graphData: fire })
    const once = { window: listeners.count(win()), stage: listeners.count(m.stage) }
    m.el.remove()
    document.body.appendChild(m.el)
    await m.el.__test_ready
    await m.el.updateComplete
    m.frames.settle()
    expect(m.stage.querySelectorAll('canvas').length).toBe(1)
    expect({ window: listeners.count(win()), stage: listeners.count(m.stage) }).toEqual(once)
    expect(observer.observing).toBe(1)
    expect(m.frames.pending).toBe(0)
    expect(atCentre(m.el, 'fire')).toBe(true)
    expect(m.drawn.texts).toContain('blaze')
    expect(m.el.shadowRoot!.querySelector('button.return')).not.toBeNull()
    const seen = events(m.el, 'mf-node-select')
    const at = screenOf(m.el, 'blaze')
    tapAt(m.stage, at.x, at.y)
    vi.advanceTimersByTime(300)
    expect(seen.map(([, d]) => (d as { id: string }).id)).toEqual(['blaze'])
  })

  it('sets up nothing when removed before its first render', async () => {
    const listeners = listenerLedger()
    const observer = observerLedger()
    const createLayout = vi.fn(async () => fakeLayout())
    const el = document.createElement('mf-force-graph')
    el.deps = { createLayout, context: () => recordingContext().ctx, requestFrame: () => 1, cancelFrame: () => {}, now: () => 0, pixelRatio: () => 1, timing: false, fonts: null }
    el.graphData = fire
    document.body.appendChild(el)
    el.remove()
    await el.updateComplete
    await Promise.resolve()
    expect(createLayout).not.toHaveBeenCalled()
    expect(observer.made).toBe(0)
    expect(el.shadowRoot?.querySelector('canvas') ?? null).toBeNull()
    expect(listeners.count(win())).toBe(0)
  })
})

// Rule: a failure while starting or drawing is logged and never leaves the
// element stuck: a start that fails reaches the caller as mf-graph-error, and a
// frame that throws is dropped, the next change drawing afresh.
describe('Failures-Are-Contained', () => {
  it('fails the start, and tells the caller, when the browser gives no 2D context', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const listeners = listenerLedger()
    const seen: unknown[] = []
    document.addEventListener('mf-graph-error', e => seen.push((e as CustomEvent).detail), { once: true })
    m = await mountCanvasGraph({ graphData: fire }, { deps: { context: () => null } })
    expect(error).toHaveBeenCalled()
    expect(seen.length).toBe(1)
    expect(m.el.focusNode('blaze')).toBe(false)
    expect(m.el.shadowRoot!.querySelector('button.return')).toBeNull()
    expect(m.frames.pending).toBe(0)
    expect(listeners.count(win())).toBe(0)
    // Nothing half set up is left running: a change asks for no frame.
    const asked = m.frames.requested
    m.el.forestSelectedId = 'x'
    await m.el.updateComplete
    expect(m.frames.requested).toBe(asked)
  })

  it('logs a frame that throws, then draws again on the next change', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let boom = false
    m = await mountCanvasGraph({ graphData: fire }, {
      onDraw: () => {
        if (!boom) return
        boom = false
        throw new Error('draw failed')
      },
    })
    boom = true
    m.el.forestSelectedId = 'x'
    await m.el.updateComplete
    m.frames.settle()
    expect(error).toHaveBeenCalled()
    expect(m.frames.pending).toBe(0)
    const draws = m.drawn.draws
    m.el.hiddenRarities = new Set(['rare'])
    await m.el.updateComplete
    m.frames.settle()
    expect(m.drawn.draws).toBe(draws + 1)
    expect(m.el.__test_frame!.nodes.map(n => n.id)).not.toContain('flame')
  })
})

/** fire with one forest link still being judged, to spark. */
const judging = (stream: 'pending' | 'kept'): GraphData => ({
  nodes: [...fire.nodes, { id: 'spark', word: 'spark', relationType: 'metaphor', val: 2, order: 1 }],
  links: [...fire.links, {
    source: 'fire', target: 'spark', relationType: 'metaphor', order: 1,
    metaphor: { grounds: ['heat'], pathKeys: [], forestSource: 'fire', forestTarget: 'spark', stream },
  }],
})
const streamOnly = () => ({ byNodeId: new Map(), nodeIdByForestId: new Map(), forest: null })

// Rule: a resting graph redraws only when what it shows changes. An unjudged
// link's flicker changes at most once a stream tick, so it is drawn no more
// often while no spark runs along it (Sparks-Run-Their-Line has those); a
// pointer moving over the graph is picked against the last frame and draws
// only when the word or line under it changes.
describe('Rest-Draws-Only-On-Change', () => {
  /** A 60 Hz screen for `ms`: the clock and timers move 16 ms, then any frame asked for runs. */
  function screen(mm: Mounted, clock: { t: number }, ms: number): void {
    for (let t = 0; t < ms; t += 16) {
      clock.t += 16
      vi.advanceTimersByTime(16)
      if (mm.frames.pending) mm.frames.run(1)
    }
  }

  it('draws an unjudged link about once per stream tick, not every frame, and stops waking once the forest is hidden', async () => {
    const clock = { t: 5000 }
    // Every roll 0.5: spells of 160 ms, and no spark (thrown below 0.35).
    m = await mountCanvasGraph({ graphData: judging('pending'), forest: streamOnly() as never }, { deps: { now: () => clock.t, random: () => 0.5 } })
    // Past the opening fly-by, which draws every frame.
    screen(m, clock, FLYBY_LANDS_MS)
    expect(m.el.__test_gliding).toBe(false)
    const draws = m.drawn.draws
    screen(m, clock, 1000)
    const flickers = m.drawn.draws - draws
    expect(flickers).toBeGreaterThanOrEqual(3)
    expect(flickers).toBeLessThanOrEqual(Math.ceil(1000 / 90) + 1)

    // Judged, the link's dots run until forest motion settles (Forest-Motion-Settles);
    // no flicker wake-up is left armed.
    m.el.graphData = judging('kept')
    await m.el.updateComplete
    screen(m, clock, 200)
    expect(vi.getTimerCount()).toBe(0)
    m.el.graphData = judging('pending')
    await m.el.updateComplete
    screen(m, clock, 200)
    m.el.forestVisible = false
    await m.el.updateComplete
    screen(m, clock, 1000)
    expect(m.frames.pending).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    const still = m.drawn.draws
    screen(m, clock, 1000)
    expect(m.drawn.draws).toBe(still)
  })

  it('clears the flicker wake-up when removed', async () => {
    const clock = { t: 5000 }
    m = await mountCanvasGraph({ graphData: judging('pending'), forest: streamOnly() as never }, { deps: { now: () => clock.t, random: () => 0.5 } })
    screen(m, clock, 300)
    m.el.remove()
    expect(vi.getTimerCount()).toBe(0)
    expect(m.frames.pending).toBe(0)
  })

  it('picks a resting graph against the last frame, and draws only when the hovered word changes', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const draws = m.drawn.draws
    vi.mocked(pick).mockClear()
    for (const [x, y] of [[20, 20], [30, 25], [40, 30]]) {
      pointer(m.stage, 'pointermove', x, y)
      m.frames.runUntilIdle()
    }
    expect(pick).toHaveBeenCalledTimes(3)
    expect(m.drawn.draws).toBe(draws)

    const at = screenOf(m.el, 'blaze')
    pointer(m.stage, 'pointermove', at.x, at.y)
    m.frames.runUntilIdle()
    expect(m.drawn.draws).toBe(draws + 1)
    pointer(m.stage, 'pointermove', at.x + 0.5, at.y)
    m.frames.runUntilIdle()
    expect(m.drawn.draws).toBe(draws + 1)
    pointer(m.stage, 'pointermove', 20, 20)
    m.frames.runUntilIdle()
    expect(m.drawn.draws).toBe(draws + 2)
    expect(m.frames.pending).toBe(0)
  })
})

// Rule: a ghost's fade follows its distance from the camera after every frame
// that moved anything, the layout's last step included.
describe('Ghost-Fades-Follow-The-Layout', () => {
  it("re-reads the ghosts' fades on the frame where the layout stops", async () => {
    const ghosted: GraphData = {
      nodes: [...fire.nodes, { id: 'smoulder', word: 'smoulder', relationType: 'synonym', val: 2, order: 2, ghost: true }],
      links: [...fire.links, { source: 'blaze', target: 'smoulder', relationType: 'synonym', order: 2, ghost: true }],
    }
    const layout = fakeLayout(3)
    let moveTo: number | null = null
    const tick = layout.tick
    layout.tick = () => {
      const more = tick()
      if (!more && moveTo !== null) layout.positions().set([0, 0, moveTo], 3 * layout.indexOf('smoulder'))
      return more
    }
    m = await mountCanvasGraph({ graphData: ghosted }, { settle: false, createLayout: async () => layout })
    m.frames.run(2)
    const ghost = () => m!.el.__test_frame!.nodes.find(n => n.id === 'smoulder')!
    const before = ghost().opacity
    // The camera looks down the z axis at the central word; the last step brings
    // the ghost most of the way to the camera.
    moveTo = 0.8 * m.el.__test_frame!.nodes.find(n => n.id === 'fire')!.depth
    m.frames.runUntilIdle()
    expect(layout.ticks).toBe(3)
    expect(ghost().opacity).toBeGreaterThan(before)
  })
})

// Rule: a frame in motion allocates no input of its own: buildFrame gets the same
// input object every frame, and the ghost fades come from two maps used in turn.
describe('Frames-Reuse-Their-Input', () => {
  it('passes one input object, and at most two ghost maps, through many moving frames', async () => {
    const ghosted: GraphData = {
      nodes: [...fire.nodes, { id: 'smoulder', word: 'smoulder', relationType: 'synonym', val: 2, order: 2, ghost: true }],
      links: [...fire.links, { source: 'blaze', target: 'smoulder', relationType: 'synonym', order: 2, ghost: true }],
    }
    m = await mountCanvasGraph({ graphData: ghosted })
    built.length = 0
    const opacities = new Set<number>()
    m.stage.focus()
    m.stage.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }))
    for (let i = 0; i < 60; i++) {
      m.frames.run(1)
      opacities.add(m.el.__test_frame!.nodes.find(n => n.id === 'smoulder')?.opacity ?? -1)
    }
    m.stage.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }))
    // The ghost crossed several fade steps, so the maps were swapped more than once.
    expect(opacities.size).toBeGreaterThanOrEqual(3)
    expect(built.length).toBe(60)
    expect(new Set(built.map(b => b.input)).size).toBe(1)
    expect(new Set(built.map(b => b.ghostFades)).size).toBeLessThanOrEqual(2)
  })
})

// Rule: a ghost's label shows in full only while the pointer is on it, as the
// old renderer's hover rule did; otherwise it keeps its own fade.
describe('Ghost-Label-Shows-On-Hover', () => {
  it('lifts the hovered ghost\'s label to full, and drops it back to its fade when the pointer leaves', async () => {
    const ghosted: GraphData = {
      nodes: [...fire.nodes, { id: 'smoulder', word: 'smoulder', relationType: 'synonym', val: 2, order: 2, ghost: true }],
      links: [...fire.links, { source: 'blaze', target: 'smoulder', relationType: 'synonym', order: 2, ghost: true }],
    }
    m = await mountCanvasGraph({ graphData: ghosted })
    const ghost = () => m!.el.__test_frame!.nodes.find(n => n.id === 'smoulder')!
    const faded = ghost().labelOpacity
    expect(faded).toBeLessThan(1)
    expect(ghost().labelBox).toBeNull()
    const at = screenOf(m.el, 'smoulder')
    pointer(m.stage, 'pointermove', at.x, at.y)
    m.frames.runUntilIdle()
    expect(ghost().labelOpacity).toBe(1)
    expect(ghost().labelBox).not.toBeNull()
    pointer(m.stage, 'pointermove', 5, 5)
    m.frames.runUntilIdle()
    expect(ghost().labelOpacity).toBe(faded)
    expect(ghost().labelBox).toBeNull()
  })
})

// Rule: a new flicker spell on an unjudged line may throw a spark, as the old
// renderer's emitParticle did; the spark runs the line once, frame by frame,
// and is dropped when the line is judged. Reduced motion throws none.
describe('Sparks-Run-Their-Line', () => {
  function screen(mm: Mounted, clock: { t: number }, ms: number): number {
    let ran = 0
    for (let t = 0; t < ms; t += 16) {
      clock.t += 16
      vi.advanceTimersByTime(16)
      if (mm.frames.pending) {
        mm.frames.run(1)
        ran++
      }
    }
    return ran
  }
  const sparksNow = (mm: Mounted) => mm.el.__test_frame!.edges.find(e => e.sparks)?.sparks ?? []

  it('runs a thrown spark along the line every frame until it reaches the far end, then rests between spells', async () => {
    const clock = { t: 5000 }
    // The first spell throws a spark (its third roll is under 0.35); no spell after it does.
    const rolls = [0.5, 0.5, 0.1]
    m = await mountCanvasGraph({ graphData: judging('pending'), forest: streamOnly() as never }, { deps: { now: () => clock.t, random: () => rolls.shift() ?? 0.5 } })
    expect(sparksNow(m)).toEqual([0])
    // In flight: a frame on every 16 ms of screen, and the spark moves on.
    expect(screen(m, clock, 1000)).toBeGreaterThanOrEqual(60)
    const halfway = sparksNow(m)[0]
    expect(halfway).toBeGreaterThan(0.2)
    expect(halfway).toBeLessThan(1)
    // It reaches the far end and is gone; then only the flicker spells draw.
    screen(m, clock, SPARK_MS)
    expect(sparksNow(m)).toEqual([])
    const ran = screen(m, clock, 1000)
    expect(ran).toBeLessThanOrEqual(Math.ceil(1000 / 90) + 1)
    expect(ran).toBeGreaterThanOrEqual(3)
  })

  // Rule: a spark that has run its line is forgotten, so the record does not grow while the forest is open.
  it('forgets a spark once SPARK_MS has passed with no new spell throwing one', async () => {
    const clock = { t: 5000 }
    const rolls = [0.5, 0.5, 0.1] // one spark, then none
    m = await mountCanvasGraph({ graphData: judging('pending'), forest: streamOnly() as never }, { deps: { now: () => clock.t, random: () => rolls.shift() ?? 0.5 } })
    const sparks = (m.el as unknown as { sparks: Map<string, number[]> }).sparks
    expect(sparks.size).toBe(1) // the baseline is real: a spark is on record
    screen(m, clock, SPARK_MS + 500)
    expect(sparks.size).toBe(0)
  })

  it('drops the sparks of a line once it is judged', async () => {
    const clock = { t: 5000 }
    m = await mountCanvasGraph({ graphData: judging('pending'), forest: streamOnly() as never }, { deps: { now: () => clock.t, random: () => 0.1 } })
    screen(m, clock, 300)
    expect(sparksNow(m).length).toBeGreaterThan(0)
    m.el.graphData = judging('kept')
    await m.el.updateComplete
    screen(m, clock, 200)
    expect(m.el.__test_frame!.edges.every(e => !e.sparks || e.sparks.length === 0)).toBe(true)
    // Judged again as unjudged, nothing from before comes back.
    m.el.graphData = judging('pending')
    await m.el.updateComplete
    m.frames.run(1)
    expect(sparksNow(m).every(t => t === 0)).toBe(true)
  })

  it('throws none under reduced motion', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }))
    try {
      const clock = { t: 5000 }
      m = await mountCanvasGraph({ graphData: judging('pending'), forest: streamOnly() as never }, { deps: { now: () => clock.t, random: () => 0.1 } })
      screen(m, clock, 1000)
      expect(m.el.__test_frame!.edges.some(e => e.sparks && e.sparks.length > 0)).toBe(false)
      expect(m.frames.pending).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// Rule: a dropped word fades out frame by frame, then the graph rests, whether
// or not a dropped line fades with it.
describe('Dropped-Words-Fade', () => {
  it('draws a dropped word fainter each frame until it is gone, then rests', async () => {
    const clock = { t: 5000 }
    const data: GraphData = { nodes: [...fire.nodes, { id: 'ash', word: 'ash', relationType: 'metaphor', val: 2, order: 1 }], links: fire.links }
    const fadeUntil = clock.t + FOREST_FADE_MS
    const forest = {
      byNodeId: new Map([['ash', { role: 'hop', forestId: 'ash', depth: 1, pathKeys: [], live: false, stream: 'fading', fadeUntil }]]),
      nodeIdByForestId: new Map([['ash', 'ash']]),
      forest: null,
    }
    m = await mountCanvasGraph({ graphData: data, forest: forest as never }, { deps: { now: () => clock.t } })
    const ash = () => m!.el.__test_frame!.nodes.find(n => n.id === 'ash')?.opacity ?? 0
    const seen: number[] = [ash()]
    expect(seen[0]).toBeGreaterThan(0.8)
    while (clock.t < fadeUntil + 200) {
      clock.t += 16
      if (m.frames.pending) m.frames.run(1)
      seen.push(ash())
    }
    // It faded through many steps, never brightening, to nothing.
    expect(new Set(seen).size).toBeGreaterThan(20)
    for (let k = 1; k < seen.length; k++) expect(seen[k]).toBeLessThanOrEqual(seen[k - 1])
    expect(seen[seen.length - 1]).toBe(0)
    // The fade is over; once the opening fly-by has landed too, the canvas rests.
    for (let t = 0; t < FLYBY_LANDS_MS && m.frames.pending; t += 16) {
      clock.t += 16
      m.frames.run(1)
    }
    expect(m.frames.pending).toBe(0)
  })
})

// Rule: forest motion (the dots on judged lines, and new sparks) runs for
// MOTION_QUIET_MS after the last change, then eases to a stop. Once settled the
// graph asks for no frames and the dots stay where they stopped; a change to the
// forest shown, its lines, the lit paths, the selection, the hover or the camera
// wakes it, and nothing else does.
describe('Forest-Motion-Settles', () => {
  const SETTLE_MS = MOTION_QUIET_MS + MOTION_EASE_MS
  const dots = (mm: Mounted) => mm.el.__test_frame!.edges.find(e => e.particles > 0)!
  const FULL = 1 / SPARK_MS
  /** fire with a second judged line, as a forest grows. */
  const grown = (): GraphData => {
    const g = judging('kept')
    return {
      nodes: [...g.nodes, { id: 'ash', word: 'ash', relationType: 'metaphor', val: 2, order: 1 }],
      links: [...g.links, {
        source: 'fire', target: 'ash', relationType: 'metaphor', order: 1,
        metaphor: { grounds: ['grey'], pathKeys: [], forestSource: 'fire', forestTarget: 'ash', stream: 'kept' },
      }],
    }
  }

  /** fire with its judged line on path p, so lighting p lights it. */
  const onPath = (): GraphData => {
    const g = judging('kept')
    g.links[3].metaphor!.pathKeys = ['p']
    return g
  }

  /** Mounted with a judged line on path p, run until it rests: settled, the baseline every wake starts from. */
  async function settled(): Promise<Mounted> {
    const mm = await mountCanvasGraph({ graphData: onPath(), forest: streamOnly() as never }, { settle: false })
    mm.frames.runUntilIdle()
    expect(dots(mm).particleSpeed).toBe(0)
    return mm
  }

  it('runs the dots for the quiet window and the ease, then asks for no frame, with the dots held where they stopped', async () => {
    m = await mountCanvasGraph({ graphData: judging('kept'), forest: streamOnly() as never }, { settle: false })
    // The camera wakes forest motion, so the quiet window starts when the opening fly-by lands.
    while (m.el.__test_gliding || m.clock.t === 1000) m.frames.run(1)
    const start = m.clock.t
    m.frames.run(2)
    const early = dots(m)
    expect(early.particleSpeed).toBeCloseTo(FULL, 12)
    m.frames.run(1)
    expect(dots(m).particleAt).not.toBe(early.particleAt)
    m.frames.runUntilIdle()
    expect(m.clock.t - start).toBeGreaterThanOrEqual(SETTLE_MS)
    expect(m.clock.t - start).toBeLessThan(SETTLE_MS + 100)
    const still = dots(m)
    expect(still.particleSpeed).toBe(0)
    const [asked, draws] = [m.frames.requested, m.drawn.draws]
    m.clock.t += 60_000
    vi.advanceTimersByTime(60_000)
    expect([m.frames.requested, m.drawn.draws]).toEqual([asked, draws])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('eases to a stop: each step along the line is no longer than the last, and the last before rest is tiny', async () => {
    m = await mountCanvasGraph({ graphData: judging('kept'), forest: streamOnly() as never }, { settle: false })
    const steps: number[] = []
    let last = -1
    for (let ran = 0; m.frames.pending && ran < 2000; ran++) {
      m.frames.run(1)
      const at = dots(m).particleAt!
      if (last >= 0) steps.push((at - last + 1) % 1)
      last = at
    }
    const full = 16 * FULL
    expect(steps[5]).toBeCloseTo(full, 9)
    const easing = steps.slice(steps.findIndex(d => d < full - 1e-9))
    expect(easing.length).toBeGreaterThan(MOTION_EASE_MS / 16 - 3)
    for (let k = 1; k < easing.length; k++) expect(easing[k]).toBeLessThanOrEqual(easing[k - 1] + 1e-12)
    expect(easing[easing.length - 1]).toBeLessThan(full / 100)
  })

  const wakes: Array<[string, (mm: Mounted) => Promise<void>]> = [
    ['the forest shown', async mm => {
      mm.el.forestVisible = false
      await mm.el.updateComplete
      mm.frames.runUntilIdle()
      mm.clock.t += SETTLE_MS * 2
      mm.el.forestVisible = true
      await mm.el.updateComplete
    }],
    ['new forest lines arriving', async mm => {
      mm.el.graphData = grown()
      await mm.el.updateComplete
    }],
    ['a path lit', async mm => {
      mm.el.forestLit = new Set(['p'])
      await mm.el.updateComplete
    }],
    ['a path unlit', async mm => {
      mm.el.forestLit = new Set(['p'])
      await mm.el.updateComplete
      mm.frames.runUntilIdle()
      expect(mm.frames.pending).toBe(0)
      mm.el.forestLit = null
      await mm.el.updateComplete
    }],
    ['a selection change', async mm => {
      mm.el.forestSelectedId = 'spark'
      await mm.el.updateComplete
    }],
    ['a hover change', async mm => {
      const at = screenOf(mm.el, 'blaze')
      pointer(mm.stage, 'pointermove', at.x, at.y)
    }],
    ['a camera move', async mm => {
      mm.stage.focus()
      mm.stage.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }))
      mm.frames.run(3)
      mm.stage.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }))
    }],
  ]

  it.each(wakes)('wakes on %s, at full speed, and settles again a quiet window and an ease later', async (_name, wake) => {
    m = await settled()
    const before = dots(m).particleAt
    await wake(m)
    const woke = m.clock.t
    expect(m.frames.pending).toBe(1)
    m.frames.run(2)
    expect(dots(m).particleSpeed).toBeCloseTo(FULL, 12)
    expect(dots(m).particleAt).not.toBe(before)
    m.frames.runUntilIdle()
    expect(m.clock.t - woke).toBeGreaterThanOrEqual(SETTLE_MS - 64)
    expect(m.clock.t - woke).toBeLessThan(SETTLE_MS + 100)
    expect(dots(m).particleSpeed).toBe(0)
  })

  it('reads reduced motion once, at setup: turned on while settled it changes nothing until the graph is set up again', async () => {
    m = await settled()
    const [before, asked] = [dots(m).particleAt, m.frames.requested]
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }))
    try {
      m.clock.t += 60_000
      vi.advanceTimersByTime(60_000)
      expect(m.frames.requested).toBe(asked)
      expect(dots(m).particleAt).toBe(before)
      // Added back, the new setup reads it: the judged line draws no dots, and the graph rests.
      m.el.remove()
      document.body.appendChild(m.el)
      await m.el.__test_ready
      await m.el.updateComplete
      m.frames.runUntilIdle()
      expect(m.el.__test_frame!.edges.some(e => e.particles > 0)).toBe(false)
      expect(m.frames.pending).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
    // Turned off again, the next setup's new camera wakes the dots, and they settle.
    m.el.remove()
    document.body.appendChild(m.el)
    await m.el.__test_ready
    await m.el.updateComplete
    m.frames.run(2)
    expect(dots(m).particleSpeed).toBeCloseTo(FULL, 12)
    m.frames.runUntilIdle()
    expect(dots(m).particleSpeed).toBe(0)
  })

  it('an orbit drag wakes settled forest motion, and it settles again afterwards', async () => {
    m = await settled()
    const before = dots(m).particleAt
    pointer(m.stage, 'pointerdown', 300, 300)
    pointer(m.stage, 'pointermove', 340, 300, 'mouse', { buttons: 1 })
    pointer(m.stage, 'pointerup', 340, 300)
    const woke = m.clock.t
    expect(m.frames.pending).toBe(1)
    m.frames.run(2)
    expect(dots(m).particleSpeed).toBeCloseTo(FULL, 12)
    expect(dots(m).particleAt).not.toBe(before)
    m.frames.runUntilIdle()
    expect(m.clock.t - woke).toBeGreaterThanOrEqual(SETTLE_MS - 64)
    // The turn coasts to rest after the drag, and the quiet window runs from its last frame.
    expect(m.clock.t - woke).toBeLessThan(SETTLE_MS + COAST_RESTS_MS)
    expect(dots(m).particleSpeed).toBe(0)
    expect(m.frames.pending).toBe(0)
  })

  it('stays settled through a redraw for any other reason, and a pointer move that changes nothing', async () => {
    m = await settled()
    const at = dots(m).particleAt
    const draws = m.drawn.draws
    m.el.hiddenRarities = new Set(['rare'])
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(m.drawn.draws).toBe(draws + 1) // the baseline is real: it drew
    pointer(m.stage, 'pointermove', 5, 5)
    m.frames.runUntilIdle()
    expect([dots(m).particleAt, dots(m).particleSpeed]).toEqual([at, 0])
    expect(m.frames.pending).toBe(0)
  })

  /** A 60 Hz screen for `ms`: the clock and timers move 16 ms, then any frame asked for runs. Returns how many ran. */
  function screen(mm: Mounted, clock: { t: number }, ms: number): number {
    let ran = 0
    for (let t = 0; t < ms; t += 16) {
      clock.t += 16
      vi.advanceTimersByTime(16)
      if (mm.frames.pending) {
        mm.frames.run(1)
        ran++
      }
    }
    return ran
  }

  it('lets an unjudged line flicker after settling, one frame a spell, without moving the dots', async () => {
    const clock = { t: 5000 }
    // ash is judged; spark is still being judged, and flickers.
    const data: GraphData = { nodes: grown().nodes, links: [...fire.links, judging('pending').links[3], grown().links[4]] }
    // Every roll 0.5: spells of 160 ms, and no spark.
    m = await mountCanvasGraph({ graphData: data, forest: streamOnly() as never }, { settle: false, deps: { now: () => clock.t, random: () => 0.5 } })
    screen(m, clock, FLYBY_LANDS_MS + SETTLE_MS + 500)
    const at = dots(m).particleAt
    expect(dots(m).particleSpeed).toBe(0)
    const ran = screen(m, clock, 1000)
    expect(ran).toBeGreaterThanOrEqual(3)
    expect(ran).toBeLessThanOrEqual(Math.ceil(1000 / 90) + 1)
    expect([dots(m).particleAt, dots(m).particleSpeed]).toEqual([at, 0])
  })

  it('throws no spark once the quiet window ends, and lets one in flight run its line', async () => {
    const clock = { t: 5000 }
    // Every roll 0.1: every new spell throws a spark.
    m = await mountCanvasGraph({ graphData: judging('pending'), forest: streamOnly() as never }, { settle: false, deps: { now: () => clock.t, random: () => 0.1 } })
    // The quiet window runs from the camera's last move: the landing of the opening fly-by.
    screen(m, clock, 16)
    while (m.el.__test_gliding) screen(m, clock, 16)
    const woke = clock.t
    const record = (m.el as unknown as { sparks: Map<string, number[]> }).sparks
    let lastThrow = -Infinity
    const watch = (ms: number) => {
      for (let t = 0; t < ms; t += 16) {
        screen(m!, clock, 16)
        for (const times of record.values()) lastThrow = Math.max(lastThrow, ...times)
      }
    }
    watch(MOTION_QUIET_MS - 200)
    // The baseline is real: sparks were thrown all through the window.
    expect(lastThrow).toBeGreaterThan(woke + MOTION_QUIET_MS - 400)
    watch(200 + SPARK_MS + 300)
    expect(lastThrow).toBeLessThan(woke + MOTION_QUIET_MS)
    const sparksNow = m.el.__test_frame!.edges.find(e => e.flicker !== undefined)?.sparks ?? []
    expect(sparksNow).toEqual([])
    expect(screen(m, clock, 1000)).toBeLessThanOrEqual(Math.ceil(1000 / 90) + 1)
  })
})

describe('Fly-By-Framing', () => {
  const cameraOf = () => (built[built.length - 1].input as { camera: { x: number; y: number; z: number; yaw: number; pitch: number } }).camera
  const onScreen = (mm: Mounted, ids: string[], pad = 0) => ids.every(id => {
    const p = screenOf(mm.el, id)
    return p.x >= pad && p.x <= VIEW.width - pad && p.y >= pad && p.y <= VIEW.height - pad
  })
  const ALL = ['fire', 'blaze', 'flame', 'ember']
  /** Runs frames one at a time until the canvas rests, and returns the farthest the camera moved in one frame. */
  const longestStep = (mm: Mounted) => {
    let last = { ...cameraOf() }
    let longest = 0
    for (let k = 0; k < 2000 && mm.frames.pending; k++) {
      mm.frames.run(1)
      const c = cameraOf()
      longest = Math.max(longest, Math.hypot(c.x - last.x, c.y - last.y, c.z - last.z))
      last = { ...c }
    }
    return longest
  }

  it('the opening search swings round the constellation and ends with every word in view, the central word in the middle', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { settle: false })
    m.frames.run(1)
    const start = { ...cameraOf() }
    const longest = longestStep(m)
    const end = cameraOf()
    // Less the sliver turned in the first frame.
    expect(end.yaw - start.yaw).toBeCloseTo(FLYBY_TURN, 2)
    expect(onScreen(m, ALL, 20)).toBe(true)
    expect(atCentre(m.el, 'fire')).toBe(true)
    // It moved, and in many small steps: no frame carries the camera far.
    const whole = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z)
    expect(whole).toBeGreaterThan(20)
    expect(longest).toBeLessThan(whole / 20)
  })

  it('follows words that are still spreading, in one move, and ends with all of them in view', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { ticks: 120, settle: false })
    const pos = m.layout.positions()
    const home = Array.from(pos)
    // The layout starts bunched and spreads over its ticks, as the real one does.
    const spread = (share: number) => home.forEach((v, i) => { pos[i] = v * share })
    spread(0.05)
    let tick = 0
    let last = { ...cameraOf() }
    let longest = 0
    while (m.frames.pending && tick < 3000) {
      spread(Math.min(1, 0.05 + 0.95 * (++tick / 120)))
      m.frames.run(1)
      const c = cameraOf()
      if (tick > 1) longest = Math.max(longest, Math.hypot(c.x - last.x, c.y - last.y, c.z - last.z))
      last = { ...c }
    }
    expect(m.frames.pending).toBe(0)
    expect(onScreen(m, ALL, 20)).toBe(true)
    // Words 60 units out at full spread: the camera pulled well back, and never leapt.
    expect(longest).toBeLessThan(10)
  })

  it('focusNode on the word already being framed adds no second swing', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { settle: false })
    m.frames.run(3)
    const start = cameraOf().yaw
    expect(m.el.focusNode('fire')).toBe(true)
    m.frames.runUntilIdle()
    // One swing in all, less the little turned in the first three frames.
    expect(cameraOf().yaw - start).toBeLessThan(FLYBY_TURN)
    expect(cameraOf().yaw - start).toBeGreaterThan(FLYBY_TURN * 0.9)
  })

  it('Return to word pressed twice ends in the same place', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const button = m.el.shadowRoot!.querySelector<HTMLButtonElement>('.return')!
    button.click()
    m.frames.runUntilIdle()
    const once = { ...cameraOf() }
    button.click()
    m.frames.runUntilIdle()
    const twice = cameraOf()
    for (const k of ['x', 'y', 'z', 'yaw', 'pitch'] as const) expect(twice[k]).toBeCloseTo(once[k], 4)
  })

  it('frameWords flies to the new words: all of them in view and larger on screen, and a drag then turns round the word clicked', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const middle = () => {
      const p = m!.layout.positions(), a = 3 * m!.layout.indexOf('blaze'), b = 3 * m!.layout.indexOf('flame')
      const c = cameraOf()
      return Math.hypot((p[a] + p[b]) / 2 - c.x, (p[a + 1] + p[b + 1]) / 2 - c.y, (p[a + 2] + p[b + 2]) / 2 - c.z)
    }
    const farBefore = middle()
    expect(m.el.frameWords(['blaze', 'flame'])).toBe(true)
    const longest = longestStep(m)
    expect(longest).toBeLessThan(8)
    expect(onScreen(m, ['blaze', 'flame'], 20)).toBe(true)
    // Nearer the pair than the whole graph's framing stood.
    expect(middle()).toBeLessThan(farBefore * 0.9)
    expectPivot(m, 'blaze', 'fire', 0x51)
  })

  it('frameWords with one new word frames the pair; with no new word, or words the graph lacks, it moves nothing', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const before = { ...cameraOf() }
    const asked = m.frames.requested
    expect(m.el.frameWords(['blaze'])).toBe(false)
    expect(m.el.frameWords(['blaze', 'blaze'])).toBe(false)
    expect(m.el.frameWords(['blaze', 'nowhere'])).toBe(false)
    expect(m.el.frameWords([])).toBe(false)
    expect(m.frames.requested).toBe(asked)
    expect(cameraOf()).toEqual(before)
    // The twin: one new word beside the word clicked is enough to fly.
    expect(m.el.frameWords(['blaze', 'ember'])).toBe(true)
    m.frames.runUntilIdle()
    expect(onScreen(m, ['blaze', 'ember'], 20)).toBe(true)
    expect(cameraOf()).not.toEqual(before)
  })

  it('frameWords leaves out a word a filter hides, and still frames the rest', async () => {
    m = await mountCanvasGraph({ graphData: fire, hiddenRarities: new Set(['rare']) as never })
    expect(m.el.frameWords(['blaze', 'flame', 'ember'])).toBe(true)
    m.frames.runUntilIdle()
    expect(onScreen(m, ['blaze', 'ember'], 20)).toBe(true)
  })

  it('a drag takes over from a fly-by at once', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.frameWords(['blaze', 'flame'])
    m.frames.run(5)
    expect(m.el.__test_gliding).toBe(true)
    pointer(m.stage, 'pointerdown', 300, 300)
    pointer(m.stage, 'pointermove', 340, 300, 'mouse', { buttons: 1 })
    m.frames.run(1)
    expect(m.el.__test_gliding).toBe(false)
    pointer(m.stage, 'pointerup', 340, 300)
    m.frames.runUntilIdle()
    expect(m.el.__test_gliding).toBe(false)
  })

  it('frames clear of the covered top and bottom: every word sits in the band between them, the central word in its middle', async () => {
    m = await mountCanvasGraph({ graphData: fire, cover: { top: 100, bottom: 220 } })
    for (const id of ALL) {
      const p = screenOf(m.el, id)
      expect(p.y, id).toBeGreaterThan(100)
      expect(p.y, id).toBeLessThan(VIEW.height - 220)
    }
    expect(screenOf(m.el, 'fire').y).toBeCloseTo((100 + VIEW.height - 220) / 2, 3)
    // The twin: with nothing covered the same graph spreads past that band.
    m.el.remove()
    m = await mountCanvasGraph({ graphData: fire })
    expect(ALL.some(id => screenOf(m!.el, id).y < 100 || screenOf(m!.el, id).y > VIEW.height - 220)).toBe(true)
  })

  it('a cover that changes re-frames a camera the player has not moved, and leaves one they have', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.cover = { top: 0, bottom: 300 }
    await m.el.updateComplete
    m.frames.runUntilIdle()
    for (const id of ALL) expect(screenOf(m.el, id).y, id).toBeLessThan(VIEW.height - 300)
    pointer(m.stage, 'pointerdown', 300, 100)
    pointer(m.stage, 'pointermove', 340, 100, 'mouse', { buttons: 1 })
    pointer(m.stage, 'pointerup', 340, 100)
    m.frames.runUntilIdle()
    m.el.cover = { top: 0, bottom: 0 }
    await m.el.updateComplete
    expect(m.el.__test_gliding).toBe(false)
  })

  it('reduced motion cuts: the first picture already frames every word and nothing glides', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }))
    m = await mountCanvasGraph({ graphData: fire }, { settle: false })
    m.frames.run(1)
    expect(m.el.__test_gliding).toBe(false)
    m.frames.runUntilIdle()
    expect(onScreen(m, ALL, 20)).toBe(true)
    m.el.frameWords(['blaze', 'flame'])
    expect(m.el.__test_gliding).toBe(false)
    vi.unstubAllGlobals()
  })
})

describe('Drag-Coasts-To-Rest', () => {
  it('after the pointer lifts the graph keeps turning, less each frame, until it rests', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    pointer(m.stage, 'pointerdown', 300, 300)
    pointer(m.stage, 'pointermove', 420, 300, 'mouse', { buttons: 1 })
    m.frames.run(1)
    pointer(m.stage, 'pointerup', 420, 300)
    const steps: number[] = []
    let last = screenOf(m.el, 'blaze').x
    for (let k = 0; k < 400 && m.frames.pending; k++) {
      m.frames.run(1)
      const x = screenOf(m.el, 'blaze').x
      steps.push(Math.abs(x - last))
      last = x
    }
    expect(m.frames.pending).toBe(0)
    const moving = steps.filter(s => s > 1e-3)
    expect(moving.length).toBeGreaterThan(10)
    expect(moving[moving.length - 1]).toBeLessThan(moving[0] / 10)
    // The central word, the pivot, never left its place.
    expect(atCentre(m.el, 'fire')).toBe(true)
  })

  it('turns as far in all as the same drag does with reduced motion, which turns at once', async () => {
    const turnOf = async (reduced: boolean) => {
      if (reduced) vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }))
      const mm = await mountCanvasGraph({ graphData: fire })
      const before = (built[built.length - 1].input as { camera: { yaw: number } }).camera.yaw
      pointer(mm.stage, 'pointerdown', 300, 300)
      pointer(mm.stage, 'pointermove', 420, 300, 'mouse', { buttons: 1 })
      pointer(mm.stage, 'pointerup', 420, 300)
      const framesRun = mm.frames.runUntilIdle()
      const turned = (built[built.length - 1].input as { camera: { yaw: number } }).camera.yaw - before
      mm.el.remove()
      vi.unstubAllGlobals()
      return { turned, framesRun }
    }
    const smooth = await turnOf(false)
    const cut = await turnOf(true)
    expect(Math.abs(cut.turned)).toBeGreaterThan(0.5)
    expect(smooth.turned).toBeCloseTo(cut.turned, 6)
    expect(cut.framesRun).toBeLessThanOrEqual(2)
    expect(smooth.framesRun).toBeGreaterThan(10)
  })
})

describe('Loading-Shows-At-The-Word', () => {
  it('marks the loading word in the frame and keeps drawing while it loads, then rests', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    expect(m.el.__test_frame!.nodes.some(n => n.loading)).toBe(false)
    m.el.loadingIds = new Set(['blaze'])
    await m.el.updateComplete
    m.frames.run(30)
    expect(m.el.__test_frame!.nodes.filter(n => n.loading).map(n => n.id)).toEqual(['blaze'])
    expect(m.frames.pending).toBe(1)
    m.el.loadingIds = new Set()
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(m.el.__test_frame!.nodes.some(n => n.loading)).toBe(false)
    expect(m.frames.pending).toBe(0)
  })

  it('a loading word that is not drawn does not keep the canvas awake', async () => {
    m = await mountCanvasGraph({ graphData: fire, hiddenRarities: new Set(['rare']) as never })
    m.el.loadingIds = new Set(['flame'])
    await m.el.updateComplete
    expect(m.frames.settle(200)).toBeLessThan(200)
    expect(m.frames.pending).toBe(0)
  })
})

describe('Home-Star-Is-Set-At-The-Word', () => {
  const button = (mm: Mounted) => mm.el.shadowRoot!.querySelector<HTMLButtonElement>('.make-home')
  const placeOf = (b: HTMLButtonElement) => {
    const [x, y] = b.style.transform.match(/-?\d+(\.\d+)?/g)!.map(Number)
    return { x: x + 22, y: y + 22 }
  }

  it('the frame marks the central word, and only it, as home', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    expect(m.el.__test_frame!.nodes.filter(n => n.home).map(n => n.id)).toEqual(['fire'])
  })

  it('offers the button beside the candidate word, named for it, and a press asks for that word as home', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    expect(button(m)).toBeNull()
    const asked = events(m.el, 'mf-node-home')
    m.el.homeCandidateId = 'blaze'
    await m.el.updateComplete
    m.frames.runUntilIdle()
    const b = button(m)!
    expect(b.classList.contains('shown')).toBe(true)
    expect(b.getAttribute('aria-label')).toBe('home-make')
    const at = placeOf(b)
    const word = screenOf(m.el, 'blaze')
    // Beside the word, not on it: the word itself stays free to click.
    expect(Math.abs(at.x - word.x)).toBeLessThan(2)
    expect(Math.abs(at.y - word.y)).toBeGreaterThan(22)
    expect(Math.abs(at.y - word.y)).toBeLessThan(40)
    b.click()
    expect(asked.map(e => (e[1] as { id: string }).id)).toEqual(['blaze'])
  })

  it('follows the word as the view turns', async () => {
    m = await mountCanvasGraph({ graphData: fire, homeCandidateId: 'blaze' })
    await m.el.updateComplete
    m.frames.runUntilIdle()
    const before = placeOf(button(m)!)
    pointer(m.stage, 'pointerdown', 300, 300)
    pointer(m.stage, 'pointermove', 380, 300, 'mouse', { buttons: 1 })
    pointer(m.stage, 'pointerup', 380, 300)
    m.frames.runUntilIdle()
    const after = placeOf(button(m)!)
    expect(Math.abs(after.x - before.x)).toBeGreaterThan(5)
    expect(Math.abs(after.x - screenOf(m.el, 'blaze').x)).toBeLessThan(2)
  })

  it('offers nothing for the central word, for no word, or for a word that is not drawn', async () => {
    m = await mountCanvasGraph({ graphData: fire, homeCandidateId: 'fire' })
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(button(m)).toBeNull()
    m.el.homeCandidateId = 'nowhere'
    await m.el.updateComplete
    expect(button(m)).toBeNull()
    m.el.homeCandidateId = 'flame'
    m.el.hiddenRarities = new Set(['rare']) as never
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(button(m)!.classList.contains('shown')).toBe(false)
  })
})

describe('Reach-Picker-Beside-The-Word', () => {
  type Box = { x: number; y: number; w: number; h: number }
  const crown = (mm: Mounted) => mm.el.shadowRoot!.querySelector<HTMLButtonElement>('.make-home')
  const picker = (mm: Mounted) => mm.el.shadowRoot!.querySelector<HTMLElement & { reach: number; updateComplete: Promise<boolean> }>('mf-reach-picker')
  const rings = (mm: Mounted) => [...(picker(mm)?.shadowRoot?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])]
  /** The box a frame-placed control covers: its transform, and its size in CSS pixels. */
  const boxOf = (e: HTMLElement, w: number, h: number): Box => {
    const [x, y] = e.style.transform.match(/-?\d+(\.\d+)?/g)!.map(Number)
    return { x, y, w, h }
  }
  const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  async function offer(id: string, pickerReach: 1 | 2 | 3 | null = 2): Promise<void> {
    m = await mountCanvasGraph({ graphData: fire, homeCandidateId: id, pickerReach })
    await m.el.updateComplete
    m.frames.runUntilIdle()
  }

  // Rule: beside the offered word, the picker sits in the crown's row, touching
  // neither the crown nor the word's label, and shows the reach it is given.
  it("sits in the crown's row, clear of the crown and of the word's label, for every word offered", async () => {
    for (const id of ['blaze', 'flame', 'ember']) {
      await offer(id, 3)
      const p = picker(m)!
      expect(p.classList.contains('shown')).toBe(true)
      const rings3 = boxOf(p, 132, 44)
      const c = boxOf(crown(m)!, 44, 44)
      const label = m.el.__test_frame!.nodes.find(n => n.id === id)!.labelBox
      expect(label).not.toBeNull() // reached the state: the word has a label to keep clear of
      expect(overlap(rings3, c)).toBe(false)
      expect(overlap(rings3, label!)).toBe(false)
      expect(Math.abs(rings3.y - c.y)).toBeLessThan(1) // the crown's row
      expect(Math.min(Math.abs(rings3.x - (c.x + 44)), Math.abs(c.x - (rings3.x + 132)))).toBeLessThan(8) // beside it
      await p.updateComplete
      expect(p.reach).toBe(3)
      expect(rings(m).map(r => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true'])
      m.el.remove()
    }
  })

  // The same rule at the edges, on hand-placed words: a 44 px crown at (x, y) over a
  // word at (wx, 300) in an 800 px view, with its label where each case puts it.
  describe('besideHome', () => {
    const spotFor = (wx: number, label: Box | null, above = true) => ({
      x: wx - 22, y: above ? 250 : 306, above,
      node: { x: wx, y: 300, radius: 4, labelBox: label } as unknown as DrawNode,
    })
    const clear = (spot: ReturnType<typeof spotFor>) => {
      const p = besideHome(spot, 800)
      const box = { x: p.x, y: p.y, w: 132, h: 44 }
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + 132).toBeLessThanOrEqual(800)
      expect(overlap(box, { x: spot.x, y: spot.y, w: 44, h: 44 })).toBe(false)
      if (spot.node.labelBox) expect(overlap(box, spot.node.labelBox)).toBe(false)
      return p.x > spot.x ? 'after' : 'before'
    }
    const right = (wx: number): Box => ({ x: wx + 10, y: 290, w: 60, h: 20 })
    const left = (wx: number): Box => ({ x: wx - 70, y: 290, w: 60, h: 20 })

    it('goes on the side away from a label beside the word', () => {
      expect(clear(spotFor(400, right(400)))).toBe('before')
      expect(clear(spotFor(400, left(400)))).toBe('after')
    })

    it('goes after the crown for a label over or under the word, or none', () => {
      expect(clear(spotFor(400, { x: 370, y: 312, w: 60, h: 20 }))).toBe('after') // under: the crown is over the word
      expect(clear(spotFor(400, { x: 370, y: 268, w: 60, h: 20 }, false))).toBe('after') // over: the crown is under it
      expect(clear(spotFor(400, null))).toBe('after')
    })

    it('takes the other side, kept clear of the label, where its own side has no room', () => {
      expect(clear(spotFor(100, right(100)))).toBe('after') // no room before
      expect(clear(spotFor(760, left(760)))).toBe('before') // no room after
      expect(clear(spotFor(760, null, false))).toBe('before')
    })
  })

  it('puts its words on the side away from the word', async () => {
    await offer('blaze')
    const p = picker(m)!
    const word = screenOf(m.el, 'blaze')
    const above = boxOf(p, 132, 44).y < word.y
    expect(p.hasAttribute('caption-above')).toBe(above)
  })

  // Rule: the picker beside the word hides with the crown.
  it('offers no picker for no word or the central word, and hides it with the crown for a word not drawn', async () => {
    await offer('fire')
    expect(crown(m)).toBeNull()
    expect(picker(m)).toBeNull()
    m.el.homeCandidateId = null
    await m.el.updateComplete
    expect(picker(m)).toBeNull()
    m.el.homeCandidateId = 'flame'
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(picker(m)!.classList.contains('shown')).toBe(true) // the twin: a drawn word shows it
    m.el.hiddenRarities = new Set(['rare']) as never
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(crown(m)!.classList.contains('shown')).toBe(false)
    expect(picker(m)!.classList.contains('shown')).toBe(false)
  })

  // Rule: the picker beside the word is not focusable while the graph is locked:
  // the app passes no reach then, and the picker is not there to focus.
  it('has nothing to focus while it is given no reach, and comes back when given one', async () => {
    await offer('blaze', null)
    expect(crown(m)).not.toBeNull() // reached the state: a word is offered
    expect(picker(m)).toBeNull()
    expect(m.el.shadowRoot!.querySelectorAll('[role="radio"]').length).toBe(0)
    m.el.pickerReach = 1
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(picker(m)!.classList.contains('shown')).toBe(true)
    m.el.pickerReach = null
    await m.el.updateComplete
    expect(picker(m)).toBeNull()
    m.el.pickerReach = 3 // and again, in the same place as before
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(picker(m)!.classList.contains('shown')).toBe(true)
  })

  // Rule: focus taken away with the picker by a lock comes back to it when it
  // returns, unless the player has put focus somewhere since.
  describe('focus across a lock', () => {
    const ringFocused = (mm: Mounted) => mm.el.shadowRoot!.activeElement === picker(mm)
      ? picker(mm)!.shadowRoot!.activeElement?.getAttribute('aria-label') ?? null
      : null
    async function lockAndReturn(during?: () => void): Promise<void> {
      m!.el.pickerReach = null
      await m!.el.updateComplete
      expect(picker(m!)).toBeNull() // reached the state: the lock took the picker away
      during?.()
      m!.el.pickerReach = 3
      await m!.el.updateComplete
      await picker(m!)!.updateComplete
      m!.frames.runUntilIdle()
    }

    it('gives focus back to the current ring when the picker returns', async () => {
      await offer('blaze', 2)
      await picker(m)!.updateComplete
      rings(m)[1].focus()
      expect(ringFocused(m)).toBe('reach-neighbours')
      await lockAndReturn()
      expect(ringFocused(m)).toBe('reach-further')
    })

    it('leaves focus where the player put it during the lock', async () => {
      await offer('blaze', 2)
      await picker(m)!.updateComplete
      rings(m)[1].focus()
      const elsewhere = document.createElement('button')
      document.body.appendChild(elsewhere)
      try {
        await lockAndReturn(() => elsewhere.focus())
        expect(document.activeElement).toBe(elsewhere)
        expect(ringFocused(m)).toBeNull()
      } finally {
        elsewhere.remove()
      }
    })

    it('does not take focus for a picker the player had left before the lock', async () => {
      await offer('blaze', 2)
      await picker(m)!.updateComplete
      rings(m)[1].focus()
      crown(m)!.focus() // left for the crown
      crown(m)!.blur()
      await lockAndReturn()
      expect(ringFocused(m)).toBeNull()
    })
  })

  // Rule: a ring chosen beside the word asks the app, outside the graph, for that reach.
  it('lets a ring chosen beside the word ask for its reach outside the graph', async () => {
    await offer('blaze', 2)
    await picker(m)!.updateComplete
    const got: number[] = []
    const hear = (e: Event) => got.push((e as CustomEvent<{ reach: number }>).detail.reach)
    document.addEventListener('mf-reach-change', hear)
    try {
      rings(m)[2].click()
      expect(got).toEqual([3])
    } finally {
      document.removeEventListener('mf-reach-change', hear)
    }
  })
})

describe('Labels-Hold-Their-Place, in the element', () => {
  it('sizes labels by depth once the view is off the flat face-on one', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.frameWords(['blaze', 'flame'])
    m.frames.runUntilIdle()
    const scales = m.el.__test_frame!.nodes.map(n => n.labelScale)
    expect(new Set(scales).size).toBeGreaterThan(1)
  })

  it('eases a new word\'s label in over several frames', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    const grown: GraphData = {
      nodes: [...fire.nodes, { id: 'spark', word: 'spark', relationType: 'synonym', val: 4, rarity: 'common', order: 1 }],
      links: [...fire.links, { source: 'fire', target: 'spark', relationType: 'synonym', order: 1 }],
    }
    m.el.graphData = grown
    await m.el.updateComplete
    // The label waits while its word blooms (Words-Bloom-In), then eases in.
    const sparkNow = () => m!.el.__test_frame!.nodes.find(n => n.id === 'spark')!
    m.frames.run(1)
    for (let i = 0; i < 30 && !sparkNow().labelBox; i++) m.frames.run(1)
    m.frames.run(1)
    const spark = sparkNow()
    expect(spark.labelBox).not.toBeNull()
    expect(spark.labelFade).toBeGreaterThan(0)
    expect(spark.labelFade).toBeLessThan(1)
    m.frames.runUntilIdle()
    expect(m.el.__test_frame!.nodes.find(n => n.id === 'spark')!.labelFade).toBe(1)
  })
})

describe('Words-Bloom-In, in the element', () => {
  let buildFull: typeof import('@/graph/frame').buildFrame
  beforeAll(async () => {
    buildFull = (await vi.importActual<typeof import('@/graph/frame')>('@/graph/frame')).buildFrame
  })
  /** Each word of the last frame, beside how it would be drawn in full: the same frame's input with no blooms. */
  const drawnAndFull = (mm: Mounted) => {
    const input = built[built.length - 1].input as FrameInput
    const full = new Map(buildFull({ ...input, blooms: null }).nodes.map(n => [n.id, n]))
    return mm.el.__test_frame!.nodes.map(n => ({ n, full: full.get(n.id)! }))
  }
  /** `base` with new words hung off blaze, in the order given. */
  const withWave = (base: GraphData, ids: readonly string[]): GraphData => ({
    nodes: [...base.nodes, ...ids.map(id => ({ id, word: id, relationType: 'synonym' as const, val: 2, rarity: 'common' as const, order: 2 }))],
    links: [...base.links, ...ids.map(id => ({ source: 'blaze', target: id, relationType: 'synonym' as const, order: 2 }))],
  })
  /** Runs frames one at a time until none is asked for, calling `each` after every one. */
  const eachFrame = (mm: Mounted, each: () => void, limit = 1000) => {
    for (let ran = 0; mm.frames.pending > 0; ran++) {
      if (ran >= limit) throw new Error(`frames still asked for after ${limit}`)
      mm.frames.run(1)
      each()
    }
  }
  const isOld = (id: string) => fire.nodes.some(n => n.id === id)

  // Rule: a word drawn for the first time starts smaller than full size and
  // grows, never shrinking, to full size by the end of its bloom. The first
  // graph of a search is the main case.
  it('grows every word of the first graph from nothing to full size', async () => {
    m = await mountCanvasGraph({ graphData: fire }, { settle: false })
    m.frames.run(1)
    const first = drawnAndFull(m)
    expect(first.map(w => w.n.id).sort()).toEqual(['blaze', 'ember', 'fire', 'flame'])
    for (const { n, full } of first) {
      expect(full.radius).toBeGreaterThan(0)
      expect(n.radius).toBeLessThan(full.radius)
    }
    const share = new Map<string, number>()
    eachFrame(m, () => {
      for (const { n, full } of drawnAndFull(m)) {
        const now = n.radius / full.radius
        expect(now).toBeGreaterThanOrEqual((share.get(n.id) ?? 0) - 1e-9)
        share.set(n.id, now)
      }
    })
    for (const { n, full } of drawnAndFull(m)) {
      expect(n.radius).toBe(full.radius)
      expect(n.opacity).toBe(full.opacity)
    }
  })

  // Rule: a word already on the graph never shrinks or regrows when new words
  // arrive. The new words of the same change do bloom, so the case is reached.
  it('never shrinks or fades a word already on the graph when new words arrive', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.graphData = withWave(fire, ['spark', 'glow'])
    await m.el.updateComplete
    let newGrew = false
    eachFrame(m, () => {
      for (const { n, full } of drawnAndFull(m)) {
        if (isOld(n.id)) {
          expect(n.radius).toBe(full.radius)
          expect(n.opacity).toBe(full.opacity)
        } else if (n.radius < full.radius) newGrew = true
      }
    })
    expect(newGrew).toBe(true)
  })

  /** When each word of a wave was first drawn at all, on the harness clock. */
  const firstDrawn = async (ids: readonly string[]) => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.graphData = withWave(fire, ids)
    await m.el.updateComplete
    const seen = new Map<string, number>()
    eachFrame(m, () => {
      for (const n of m!.el.__test_frame!.nodes) if (n.opacity > 0 && !seen.has(n.id)) seen.set(n.id, m!.clock.t)
    })
    return ids.map(id => seen.get(id)!)
  }

  // Rule: words of one wave start in arrival order and the whole wave starts
  // within WAVE_SPAN_MS. The ids run against their arrival order, so a wave
  // started by id would fail.
  it('starts the words of a big wave in arrival order, all within the span', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `w${String(29 - i).padStart(2, '0')}`)
    const times = await firstDrawn(ids)
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1])
    const spread = times[times.length - 1] - times[0]
    expect(spread).toBeLessThanOrEqual(WAVE_SPAN_MS + 16)
    // Negative twin: not one batch.
    expect(spread).toBeGreaterThan(WAVE_SPAN_MS - 100)
  })

  // Negative twin: a small wave is not squeezed; its words start WAVE_GAP_MS apart.
  it('starts the words of a small wave WAVE_GAP_MS apart', async () => {
    const times = await firstDrawn(['spark', 'glow', 'cinder'])
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(WAVE_GAP_MS - 16)
    expect(times[1] - times[0]).toBeLessThanOrEqual(WAVE_GAP_MS + 16)
    expect(times[2] - times[0]).toBeGreaterThanOrEqual(2 * WAVE_GAP_MS - 16)
    expect(times[2] - times[0]).toBeLessThanOrEqual(2 * WAVE_GAP_MS + 16)
  })

  // Rule: with reduced motion a new word's size is full from its first frame
  // and only its opacity eases. Twin of the first test, where it starts small.
  it('under reduced motion draws a new word full size from its first frame and only fades it in', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} }))
    m = await mountCanvasGraph({ graphData: fire }, { settle: false })
    m.frames.run(1)
    for (const { n, full } of drawnAndFull(m)) {
      expect(n.radius).toBe(full.radius)
      expect(n.opacity).toBeLessThan(full.opacity)
    }
    let fading = false
    eachFrame(m, () => {
      for (const { n, full } of drawnAndFull(m)) {
        expect(n.radius).toBe(full.radius)
        if (n.opacity > 0 && n.opacity < full.opacity) fading = true
      }
    })
    expect(fading).toBe(true)
    for (const { n, full } of drawnAndFull(m)) expect(n.opacity).toBe(full.opacity)
    vi.unstubAllGlobals()
  })

  // Rule: the render loop keeps running while a bloom is active and rests after it ends.
  it('keeps drawing while new words bloom, then rests', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.graphData = withWave(fire, ['spark', 'glow'])
    await m.el.updateComplete
    const from = m.clock.t
    m.frames.runUntilIdle()
    // The fake layout rests after a few steps; the second word's bloom ends 440 ms in.
    expect(m.clock.t - from).toBeGreaterThanOrEqual(WAVE_GAP_MS + BLOOM_MS)
    expect(m.frames.pending).toBe(0)
    const asked = m.frames.requested
    vi.advanceTimersByTime(5000)
    expect(m.frames.requested).toBe(asked)
  })

  // Negative twin: a change that brings no new word rests as soon as the layout does.
  it('rests as soon as the layout does when a change brings no new word', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.graphData = { nodes: fire.nodes, links: [...fire.links, { source: 'blaze', target: 'flame', relationType: 'synonym', order: 2 }] }
    await m.el.updateComplete
    const from = m.clock.t
    m.frames.runUntilIdle()
    expect(m.layout.setGraphCalls).toBe(2)
    expect(m.clock.t - from).toBeLessThan(BLOOM_MS / 2)
  })

  // Rule: a new word's label waits until its mark is most of the way grown, then eases in.
  it('holds a new word\'s label until its mark is most grown, then eases it in', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.graphData = withWave(fire, ['spark'])
    await m.el.updateComplete
    let opened: { share: number; fade: number } | null = null
    eachFrame(m, () => {
      const w = drawnAndFull(m!).find(x => x.n.id === 'spark')!
      const share = w.n.radius / w.full.radius
      if (share < LABEL_FROM - 1e-9) expect(w.n.labelBox).toBeNull()
      else if (!opened && w.n.labelBox) opened = { share, fade: w.n.labelFade }
    })
    expect(opened).not.toBeNull()
    expect(opened!.share).toBeGreaterThanOrEqual(LABEL_FROM - 1e-9)
    expect(opened!.fade).toBeGreaterThan(0)
    expect(opened!.fade).toBeLessThan(1)
    expect(m.el.__test_frame!.nodes.find(n => n.id === 'spark')!.labelFade).toBe(1)
  })

  const homeButton = (mm: Mounted) => mm.el.shadowRoot!.querySelector<HTMLButtonElement>('.make-home')

  /** How far the home button sits from its word, CSS pixels, as placeOf in Home-Star-Is-Set-At-The-Word reads it. */
  const crownOffset = (mm: Mounted, id: string) => {
    const [x, y] = homeButton(mm)!.style.transform.match(/-?\d+(\.\d+)?/g)!.map(Number)
    const word = screenOf(mm.el, id)
    return { dx: x + 22 - word.x, dy: y + 22 - word.y }
  }

  // Rule: blooming words never make the home crown flicker: beside a word
  // already on the graph it stays shown, at the same offset, while new words
  // bloom (the camera may still re-aim at the new words; the crown follows)...
  it('keeps the home crown shown and in place beside an old word while new words bloom', async () => {
    m = await mountCanvasGraph({ graphData: fire, homeCandidateId: 'blaze' })
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(homeButton(m)!.classList.contains('shown')).toBe(true)
    const before = crownOffset(m, 'blaze')
    m.el.graphData = withWave(fire, ['spark', 'glow'])
    await m.el.updateComplete
    let frames = 0
    eachFrame(m, () => {
      frames++
      expect(homeButton(m!)!.classList.contains('shown')).toBe(true)
      const now = crownOffset(m!, 'blaze')
      expect(Math.abs(now.dx - before.dx)).toBeLessThanOrEqual(1)
      expect(Math.abs(now.dy - before.dy)).toBeLessThanOrEqual(1)
    })
    expect(frames).toBeGreaterThan((WAVE_GAP_MS + BLOOM_MS) / 16 - 2)
  })

  // ...and beside a word that is itself blooming it shows once and stays.
  it('shows the home crown once, and for good, beside a word that is blooming', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    m.el.graphData = withWave(fire, ['spark', 'glow'])
    m.el.homeCandidateId = 'glow'
    await m.el.updateComplete
    const states: boolean[] = []
    eachFrame(m, () => { states.push(homeButton(m!)!.classList.contains('shown')) })
    const turns = states.filter((v, i) => i > 0 && v !== states[i - 1]).length
    expect(states.at(-1)).toBe(true)
    expect(turns).toBeLessThanOrEqual(1)
  })
})
