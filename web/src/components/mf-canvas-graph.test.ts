import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { GraphData } from '@/graph/types'
import { FOREST_RING } from '@/graph/forest'
import { fakeLayout, mountCanvasGraph, pointer, screenOf, tapAt, VIEW, type Mounted } from './testing/canvas-graph-harness'
import { pick } from '@/graph/pick'

vi.mock('@/lib/strings', () => ({
  getString: (id: string, args?: Record<string, string>) => (id === 'graph-return' ? `Return to ${args?.word}` : id),
}))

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
    pointer(m.stage, 'pointermove', 600, 380, 'mouse', { buttons: 1 })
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

// Rule: grade mode is retired. Its properties are taken and ignored, and the
// first one set brings one warning, never more.
describe('Grade-Mode-Deprecated', () => {
  it('warns once, ignores grade properties and keeps drawing the browse graph', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    m = await mountCanvasGraph({ graphData: fire })
    expect(warn).not.toHaveBeenCalled()
    const seen = events(m.el, 'chain-selected', 'mf-node-select')
    m.el.mode = 'grade'
    m.el.gradeChains = [{ chain_signature: 's', chain: [] } as never]
    await m.el.updateComplete
    m.el.pathFilter = 'graded'
    m.el.judgements = []
    await m.el.updateComplete
    m.frames.runUntilIdle()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/grade mode is retired/)
    expect(m.el.__test_frame!.nodes.map(n => n.id).sort()).toEqual(['blaze', 'ember', 'fire', 'flame'])
    const at = screenOf(m.el, 'blaze')
    tapAt(m.stage, at.x, at.y)
    vi.advanceTimersByTime(300)
    expect(seen.map(([name]) => name)).toEqual(['mf-node-select'])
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

  it('copies a word on a long press', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    m = await mountCanvasGraph({ graphData: fire })
    const seen = events(m.el, 'mf-node-copy')
    const at = screenOf(m.el, 'ember')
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
