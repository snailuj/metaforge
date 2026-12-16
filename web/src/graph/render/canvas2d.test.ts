import { describe, it, expect, vi } from 'vitest'
import type { DrawEdge, DrawNode, Frame, GlowMethod, NodeKind } from '../frame'
import { GROUND, LABEL_STYLES, SELECT_RING, placeLabels, type MeasureText } from '../labels'
import { FOREST_COLOURS, NODE_COLOURS, RARITY_COLOURS } from '../colours'
import { createCanvasLayer, type CanvasLayer } from './canvas2d'
import { pick } from '../pick'
import { mulberry32 } from '@/lib/random'

// A recording 2D context: every method call and every property set, in order.
// measureText is a question, not a drawing, so it answers without recording.
interface Recorder {
  ctx: CanvasRenderingContext2D
  log: unknown[][]
  /** Text measured, with the font set at the time. */
  measured: string[]
}

function recorder(): Recorder {
  const log: unknown[][] = []
  const measured: string[] = []
  const state: Record<string, unknown> = {}
  let made = 0
  const name = (v: unknown) => (v && typeof v === 'object' && '__tag' in v ? (v as { __tag: string }).__tag : v)
  const ctx = new Proxy({}, {
    get(_t, p: string) {
      if (p === 'measureText') return (s: string) => { measured.push(`${state.font}|${s}`); return { width: s.length * 7 } }
      if (p === 'createRadialGradient' || p === 'createLinearGradient') {
        return (...args: unknown[]) => {
          const tag = `gradient${made++}`
          log.push([p, ...args])
          return { __tag: tag, addColorStop: (...a: unknown[]) => log.push([`${tag}.addColorStop`, ...a]) }
        }
      }
      if (p in state) return state[p]
      return (...args: unknown[]) => { log.push([p, ...args.map(name)]) }
    },
    set(_t, p: string, v) {
      state[p] = v
      log.push(['=', p, name(v)])
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  return { ctx, log, measured }
}

function mounted(width = 800, height = 600, pixelRatio = 2, fonts: EventTarget | null = null) {
  const main = recorder()
  const sprites: Recorder[] = []
  const spriteSizes: number[][] = []
  const layer = createCanvasLayer({
    fonts,
    context: () => main.ctx,
    makeCanvas: (w, h) => {
      const s = recorder()
      sprites.push(s)
      spriteSizes.push([w, h])
      return { canvas: { __tag: `sprite${sprites.length}` } as unknown as CanvasImageSource, ctx: s.ctx }
    },
  })
  const host = document.createElement('div')
  layer.mount(host)
  layer.resize(width, height, pixelRatio)
  return { layer, main, sprites, spriteSizes, host }
}

function drawLog(layer: CanvasLayer, main: Recorder, frame: Frame): unknown[][] {
  main.log.length = 0
  layer.draw(frame)
  return main.log.map(entry => [...entry])
}

function node(over: Partial<DrawNode> & { id: string }): DrawNode {
  return {
    index: 0, x: 0, y: 0, depth: 100, radius: 3, kind: 'common', label: over.id, colour: RARITY_COLOURS.common,
    opacity: 0.9, lit: false, ghost: false, selected: false, pressed: false, pending: false, fading: false,
    labelOpacity: 1, home: false, loading: false, labelScale: 1, labelFade: 1, labelBox: null, ...over,
  }
}

function edge(nodes: DrawNode[], a: number, b: number, over: Partial<DrawEdge> = {}): DrawEdge {
  return {
    a, b, x1: nodes[a]?.x ?? -40, y1: nodes[a]?.y ?? 700, x2: nodes[b].x, y2: nodes[b].y,
    colour: '#e8e0d4', opacity: 0.09, width: 1, lit: false, arrow: 0, particles: 0, particleSpeed: 0, ...over,
  }
}

/** One of everything a frame can hold, labels placed, far to near. */
function richFrame(measure: MeasureText, glow: GlowMethod = 'full', time = 1234): Frame {
  const nodes = [
    node({ id: 'far', x: 700, y: 80, depth: 480, radius: 1, kind: 'rare', colour: RARITY_COLOURS.rare }),
    node({ id: 'ghost', x: 620, y: 500, depth: 400, radius: 2, ghost: true, opacity: 0.2, labelOpacity: 0.3 }),
    node({ id: 'hop', x: 520, y: 220, depth: 300, radius: 2, kind: 'forest-hop', colour: FOREST_COLOURS.hop }),
    node({ id: 'lithop', x: 460, y: 330, depth: 280, radius: 2, kind: 'forest-hop', colour: FOREST_COLOURS.hop, lit: true }),
    node({ id: 'endpoint', x: 620, y: 300, depth: 260, radius: 4, kind: 'forest-endpoint', colour: FOREST_COLOURS.endpoint, mark: '✦', lit: true }),
    node({ id: 'quiet', x: 640, y: 420, depth: 250, radius: 4, kind: 'forest-endpoint', colour: FOREST_COLOURS.endpoint, selected: true }),
    node({ id: 'unjudged', x: 300, y: 480, depth: 240, radius: 4, kind: 'forest-endpoint', colour: FOREST_COLOURS.endpoint, pending: true, opacity: 0.63, labelOpacity: 0.75 }),
    node({ id: 'dropped', x: 160, y: 420, depth: 220, radius: 2, kind: 'forest-hop', colour: FOREST_COLOURS.hop, fading: true, opacity: 0.4, labelOpacity: 0.44 }),
    node({ id: 'unusual', x: 200, y: 160, depth: 200, radius: 3, kind: 'unusual', colour: RARITY_COLOURS.unusual, labelOpacity: 0.45 }),
    node({ id: 'common', x: 300, y: 120, depth: 150, radius: 3 }),
    node({ id: 'centre', x: 400, y: 300, depth: 120, radius: 5, kind: 'central', colour: NODE_COLOURS.central, opacity: 0.9 }),
    node({ id: 'near', x: 330, y: 380, depth: 40, radius: 9, kind: 'common' }),
  ].map((n, i) => ({ ...n, index: i }))
  const at = (id: string) => nodes.findIndex(n => n.id === id)
  const c = at('centre')
  const edges = [
    edge(nodes, c, at('far')),
    edge(nodes, c, at('common'), { width: 1 }),
    edge(nodes, c, at('ghost'), { width: 0.3, opacity: 0.03 }),
    edge(nodes, -1, at('near')),
    edge(nodes, c, at('lithop'), {
      colour: FOREST_COLOURS.spark, opacity: 0.6, width: 2.4, lit: true, particles: 4, particleSpeed: 0.00027,
      label: ['steady heat'], groundAt: { x: 430, y: 250, depth: 290 },
    }),
    edge(nodes, at('lithop'), at('endpoint'), { colour: FOREST_COLOURS.spark, opacity: 0.6, width: 2.4, lit: true, particles: 4, particleSpeed: 0.00027 }),
    edge(nodes, c, at('hop'), { colour: FOREST_COLOURS.branch, opacity: 0.51, width: 1.1, particles: 2, particleSpeed: 0.00027 }),
    edge(nodes, at('hop'), at('quiet'), { colour: FOREST_COLOURS.branch, opacity: 0.51, width: 1.1, arrow: 3.5 }),
    edge(nodes, c, at('unjudged'), { colour: FOREST_COLOURS.spark, opacity: 0.6, width: 1.1, flicker: 0.4 }),
    edge(nodes, c, at('dropped'), { colour: FOREST_COLOURS.branch, opacity: 0.2, width: 1.1 }),
  ]
  const frame: Frame = { time, nodes, edges, glow }
  placeLabels(frame, measure, 'ghost', { viewport: { width: 800, height: 600 } })
  return frame
}

describe('Canvas-Draws-The-Frame: drawing the same frame twice gives the same pixels', () => {
  it('makes the same calls for the same frame, for every glow method, on this layer and a fresh one', () => {
    for (const glow of ['full', 'sprite', 'off'] as GlowMethod[]) {
      const { layer, main } = mounted()
      const frame = richFrame(layer.measure, glow)
      const labelled = frame.nodes.filter(n => n.labelBox).length
      expect(labelled).toBeGreaterThan(8)

      const first = drawLog(layer, main, frame)
      const second = drawLog(layer, main, frame)
      expect(first.filter(e => e[0] === 'fillText').length).toBeGreaterThanOrEqual(labelled)
      expect(first.filter(e => e[0] === 'stroke').length).toBeGreaterThanOrEqual(frame.edges.length)
      expect(second).toEqual(first)

      const fresh = mounted()
      expect(drawLog(fresh.layer, fresh.main, frame)).toEqual(first)
    }
  })
})

describe('Canvas-Draws-The-Frame: a change to any drawn field changes the picture', () => {
  type Change = [string, (f: Frame) => void]
  const byId = (f: Frame, id: string) => f.nodes.find(n => n.id === id)!
  // `pending`, `fading` and `ghost` reach the picture through `opacity`,
  // `labelOpacity` and label placement, which the frame and placeLabels set for
  // them; the grounds on `DrawEdge.label` reach it through `labelRows`. The
  // dots are drawn at `particleAt`; `particleSpeed` tells the owner they move.
  const changes: Change[] = [
    ['node x', f => { byId(f, 'common').x += 5 }],
    ['node y', f => { byId(f, 'common').y += 5 }],
    ['node depth', f => { byId(f, 'common').depth = 300 }],
    ['node radius', f => { byId(f, 'common').radius = 6 }],
    ['node kind', f => { byId(f, 'common').kind = 'rare' }],
    ['node label', f => { byId(f, 'common').label = 'other' }],
    ['node colour', f => { byId(f, 'common').colour = '#123456' }],
    ['node opacity', f => { byId(f, 'common').opacity = 0.5 }],
    ['node lit', f => { byId(f, 'common').lit = true }],
    ['node selected', f => { byId(f, 'common').selected = true }],
    ['node pressed', f => { byId(f, 'common').pressed = true }],
    ['node mark', f => { byId(f, 'endpoint').mark = undefined }],
    ['node labelOpacity', f => { byId(f, 'common').labelOpacity = 0.5 }],
    ['node labelBox', f => { byId(f, 'common').labelBox!.x += 10 }],
    ['lit endpoint', f => { byId(f, 'endpoint').lit = false }],
    ['lit hop', f => { byId(f, 'lithop').lit = false }],
    ['edge x1', f => { f.edges[0].x1 += 3 }],
    ['edge y1', f => { f.edges[0].y1 += 3 }],
    ['edge x2', f => { f.edges[0].x2 += 3 }],
    ['edge y2', f => { f.edges[0].y2 += 3 }],
    // A line fades with its farther end, so drop the end that is farther: here, a.
    ['edge a', f => { f.edges[7].a = -1 }],
    ['edge b', f => { f.edges[1].b = -1 }],
    ['edge colour', f => { f.edges[0].colour = '#123456' }],
    ['edge opacity', f => { f.edges[0].opacity = 0.5 }],
    ['edge width', f => { f.edges[0].width = 2 }],
    ['edge lit', f => { f.edges[6].lit = true }],
    ['edge arrow', f => { f.edges[7].arrow = 0 }],
    ['edge particles', f => { f.edges[6].particles = 0 }],
    ['edge particleAt', f => { f.edges[6].particleAt = 0.3 }],
    ['edge flicker', f => { f.edges[8].flicker = 0.9 }],
    ['edge labelBox', f => { f.edges[4].labelBox!.x += 10 }],
    ['edge labelRows', f => { f.edges[4].labelRows = ['other'] }],
    ['edge sparks', f => { f.edges[8].sparks = [0.5] }],
  ]

  it('changes the calls for each field, and leaves them alone for an equal copy', () => {
    const { layer, main } = mounted()
    const base = drawLog(layer, main, richFrame(layer.measure))
    expect(drawLog(layer, main, richFrame(layer.measure))).toEqual(base)
    const unchanged = changes.filter(([, change]) => {
      const frame = richFrame(layer.measure)
      change(frame)
      return JSON.stringify(drawLog(layer, main, frame)) === JSON.stringify(base)
    }).map(([name]) => name)
    expect(unchanged).toEqual([])
  })
})

describe('Canvas-Draws-The-Frame: each glow method does the work it names, and no other glow work', () => {
  const blurs = (log: unknown[][]) => log.filter(e => e[0] === '=' && e[1] === 'shadowBlur').map(e => e[2] as number)
  const stamps = (log: unknown[][]) => log.filter(e => e[0] === 'drawImage').length
  const glowing = (frame: Frame) => ({
    pills: frame.nodes.filter(n => n.labelBox && (n.kind === 'central' || (n.kind === 'forest-endpoint' && n.lit))).length,
    lines: frame.edges.filter(e => e.lit).length,
  })

  it("'off' never blurs and stamps nothing", () => {
    const { layer, main, sprites } = mounted()
    const log = drawLog(layer, main, richFrame(layer.measure, 'off'))
    expect(blurs(log).every(v => v <= 0)).toBe(true)
    expect(stamps(log)).toBe(0)
    expect(sprites.length).toBe(0)
  })

  it("'full' blurs each glowing pill and lit line by the pixel ratio, clears the blur after each, and stamps nothing", () => {
    const { layer, main, sprites } = mounted(800, 600, 3)
    const frame = richFrame(layer.measure, 'full')
    const { pills, lines } = glowing(frame)
    expect(pills).toBe(2)
    expect(lines).toBe(2)
    const set = blurs(drawLog(layer, main, frame))
    const positive = set.filter(v => v > 0)
    expect(positive.length).toBe(pills + lines)
    // Live blur ignores the canvas transform, so it is given in device pixels.
    expect(positive.every(v => v % 3 === 0)).toBe(true)
    for (let i = 0; i < set.length; i++) if (set[i] > 0) expect(set[i + 1]).toBe(0)
    expect(stamps(main.log)).toBe(0)
    expect(sprites.length).toBe(0)
  })

  it("'sprite' stamps one image per glowing pill, builds each image once across frames, and never blurs", () => {
    const { layer, main, sprites } = mounted()
    const frame = richFrame(layer.measure, 'sprite')
    const { pills } = glowing(frame)
    const first = drawLog(layer, main, frame)
    expect(stamps(first)).toBe(pills)
    expect(sprites.length).toBe(pills)
    const second = drawLog(layer, main, frame)
    expect(stamps(second)).toBe(pills)
    expect(sprites.length).toBe(pills)
    expect(blurs([...first, ...second]).every(v => v <= 0)).toBe(true)
    // Each sprite is a glow painted once: a gradient filling its surface.
    for (const s of sprites) expect(s.log.some(e => e[0] === 'fillRect')).toBe(true)
  })

  it("'sprite' builds a bounded set of images however many pill widths glow, and none on the next frame", () => {
    const { layer, main, sprites, spriteSizes } = mounted(1600, 1200, 2)
    // 120 lit endpoints, each label a different width.
    const nodes = Array.from({ length: 120 }, (_, i) => node({
      id: `e${i}`, label: 'x'.repeat(3 + i), kind: 'forest-endpoint', colour: FOREST_COLOURS.endpoint, lit: true,
      x: 40 + (i % 4) * 400, y: 20 + Math.floor(i / 4) * 38, depth: 100, radius: 4,
    }))
    const frame: Frame = { time: 0, nodes, edges: [], glow: 'sprite' }
    for (const n of nodes) n.labelBox = { x: n.x, y: n.y, w: 2 * 11 + 7 * n.label.length, h: 26 }
    const first = drawLog(layer, main, frame)
    expect(stamps(first)).toBe(120)
    const built = sprites.length
    expect(built).toBeLessThanOrEqual(64)
    drawLog(layer, main, frame)
    expect(sprites.length).toBe(built)
    // Each stamp still covers its own pill with the full glow margin on every side.
    const glowBlur = 12
    first.filter(e => e[0] === 'drawImage').forEach((e, i) => {
      const b = nodes[i].labelBox!
      const [x, y, w, h] = e.slice(2) as number[]
      expect(x).toBeCloseTo(b.x - 2 * glowBlur)
      expect(y).toBeCloseTo(b.y - 2 * glowBlur)
      expect(w).toBeCloseTo(b.w + 4 * glowBlur)
      expect(h).toBeCloseTo(b.h + 4 * glowBlur)
    })
    expect(spriteSizes.length).toBe(built)
  })
})

// Rule: the layer draws each dot where the frame puts it and adds no motion of
// its own, so a frame draws the same at any time. buildFrame moves the dots by its
// motion clock and holds them still once forest motion settles (frame.test.ts,
// Forest-Motion-Settles).
describe('Canvas-Draws-The-Frame: the dots sit where the frame puts them, so time alone moves nothing', () => {
  const at = (measure: MeasureText, time: number, run?: number) => {
    const frame = richFrame(measure, 'full', time)
    for (const e of frame.edges) e.particleAt = run
    return frame
  }

  it('draws a frame the same at any time', () => {
    const { layer, main } = mounted()
    const still = drawLog(layer, main, at(layer.measure, 0))
    expect(still.some(e => e[0] === 'arc')).toBe(true)
    for (const time of [16, 1000, 98765.4]) expect(drawLog(layer, main, at(layer.measure, time))).toEqual(still)
  })

  it('spaces n dots evenly from particleAt along the line, wrapping at the far end', () => {
    const { layer, main } = mounted()
    for (const run of [undefined, 0, 0.3, 0.9]) {
      const frame = at(layer.measure, 1234, run)
      const e = frame.edges[6]
      expect(e.particles).toBe(2) // the baseline is real: the line has dots
      const centres = drawLog(layer, main, frame).filter(c => c[0] === 'arc' && c[3] === 1.5).map(c => [c[1], c[2]] as number[])
      for (let k = 0; k < e.particles; k++) {
        const t0 = (k + 0.5) / e.particles + (run ?? 0)
        const t = t0 - Math.floor(t0)
        const want = [e.x1 + (e.x2 - e.x1) * t, e.y1 + (e.y2 - e.y1) * t]
        expect(centres.some(([x, y]) => Math.abs(x - want[0]) < 1e-9 && Math.abs(y - want[1]) < 1e-9), `run ${run}, dot ${k}`).toBe(true)
      }
    }
  })
})

describe('Canvas-Draws-The-Frame: the canvas has a device pixel per screen pixel, and draws in CSS pixels', () => {
  it('sizes the canvas by the pixel ratio and scales drawing to match', () => {
    const { layer, main, host } = mounted(390, 844, 3.5)
    const canvas = host.querySelector('canvas')!
    expect(canvas).not.toBeNull()
    expect([canvas.width, canvas.height]).toEqual([1365, 2954])
    expect([canvas.style.width, canvas.style.height]).toEqual(['390px', '844px'])
    const log = drawLog(layer, main, richFrame(layer.measure))
    expect(log.slice(0, 3)).toEqual([['save'], ['setTransform', 3.5, 0, 0, 3.5, 0, 0], ['clearRect', 0, 0, 390, 844]])
    expect(log[log.length - 1]).toEqual(['restore'])
  })

  it('paints glow sprites again at a new pixel ratio, at the new sharpness', () => {
    const { layer, main, sprites, spriteSizes } = mounted(800, 600, 2)
    const frame = richFrame(layer.measure, 'sprite')
    drawLog(layer, main, frame)
    const built = sprites.length
    expect(built).toBeGreaterThan(0)
    const before = spriteSizes.slice(0, built)

    layer.resize(800, 600, 3)
    drawLog(layer, main, frame)
    expect(sprites.length).toBe(2 * built)
    const after = spriteSizes.slice(built)
    for (let i = 0; i < built; i++) expect(after[i][0]).toBeGreaterThan(before[i][0] * 1.4)
  })

  it('logs a resize that comes before mount, which has no canvas to size', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const layer = createCanvasLayer({ context: () => recorder().ctx, fonts: null })
    layer.resize(800, 600, 2)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/before mount/)
    warn.mockRestore()
  })

  it('keeps its size when asked for one that is not a size', () => {
    const { layer, host } = mounted(800, 600, 2)
    const canvas = host.querySelector('canvas')!
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const [w, h, r] of [[0, 600, 2], [800, Number.NaN, 2], [800, 600, 0], [800, 600, Infinity]]) {
      layer.resize(w, h, r)
      expect([canvas.width, canvas.height, canvas.style.width]).toEqual([1600, 1200, '800px'])
    }
    // Recoverable, so logged rather than thrown.
    expect(warn).toHaveBeenCalledTimes(4)
    warn.mockRestore()
  })
})

describe('Canvas-Draws-The-Frame: label widths come from the label font, and are measured again once web fonts load', () => {
  it('measures each text once in its kind\'s font, until fonts finish loading', () => {
    const fonts = new EventTarget()
    const { layer, main } = mounted(800, 600, 2, fonts)
    expect(layer.measure('meaning', 'common')).toBe(49)
    expect(layer.measure('meaning', 'common')).toBe(49)
    layer.measure('meaning', 'central')
    expect(main.measured).toEqual([`${LABEL_STYLES.common.font}|meaning`, `${LABEL_STYLES.central.font}|meaning`])
    fonts.dispatchEvent(new Event('loadingdone'))
    layer.measure('meaning', 'common')
    expect(main.measured.length).toBe(3)
  })

  it('tells its owner when a late font changes widths, and stops listening once destroyed', () => {
    const fonts = new EventTarget()
    const changed = vi.fn()
    const main = recorder()
    const layer = createCanvasLayer({ fonts, context: () => main.ctx, onMeasureChange: changed })
    layer.mount(document.createElement('div'))
    layer.measure('meaning', 'common')
    expect(changed).not.toHaveBeenCalled()
    fonts.dispatchEvent(new Event('loadingdone'))
    expect(changed).toHaveBeenCalledTimes(1)
    // By the time the owner hears, the old widths are gone: the next measure asks the font again.
    layer.measure('meaning', 'common')
    expect(main.measured.length).toBe(2)
    layer.destroy()
    fonts.dispatchEvent(new Event('loadingdone'))
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('cannot measure before mount or after destroy, and takes its canvas away on destroy', () => {
    const fonts = new EventTarget()
    const before = createCanvasLayer({ context: () => recorder().ctx })
    expect(() => before.measure('word', 'common')).toThrow(/before mount/)
    const { layer, host } = mounted(800, 600, 2, fonts)
    expect(host.querySelector('canvas')).not.toBeNull()
    layer.destroy()
    expect(host.querySelector('canvas')).toBeNull()
    expect(() => layer.measure('word', 'common')).toThrow(/before mount/)
    fonts.dispatchEvent(new Event('loadingdone'))
  })
})

/**
 * How far from (cx, cy) a run of calls paints: a fill reaches its path's farthest
 * point and a stroke that plus half the line width. A call this does not model
 * throws, so a new kind of paint cannot slip past the bound unmeasured. A real
 * canvas throws on a negative arc radius, so that throws here too.
 */
function paintReach(log: unknown[][], cx: number, cy: number): number {
  let lineWidth = 1
  let path = 0
  let far = 0
  const point = (x: number, y: number) => { path = Math.max(path, Math.hypot(x - cx, y - cy)) }
  for (const [op, ...args] of log) {
    const v = args as number[]
    if (op === '=') { if (args[0] === 'lineWidth') lineWidth = args[1] as number }
    else if (op === 'beginPath') path = 0
    else if (op === 'moveTo' || op === 'lineTo') point(v[0], v[1])
    else if (op === 'arc') {
      if (!(v[2] >= 0)) throw new Error(`arc with radius ${v[2]}`)
      path = Math.max(path, Math.hypot(v[0] - cx, v[1] - cy) + v[2])
    } else if (op === 'rect') {
      point(v[0], v[1]); point(v[0] + v[2], v[1]); point(v[0], v[1] + v[3]); point(v[0] + v[2], v[1] + v[3])
    } else if (op === 'fill') far = Math.max(far, path)
    else if (op === 'stroke') far = Math.max(far, path + lineWidth / 2)
    else if (!['save', 'restore', 'setTransform', 'clearRect', 'closePath'].includes(op as string)) throw new Error(`paintReach: no rule for ${String(op)}`)
  }
  return far
}

/** WCAG contrast ratio of two hex colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16)
    const [r, g, bl] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
      const c = v / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
// What the rings sit on: the page behind the canvas (--colour-bg-primary), the
// gold pill and the forest plate (--colour-forest-label-bg-strong, near opaque).
const PAGE = '#1a1a2e'
const PLATE = '#08121e'

const ALL_KINDS: NodeKind[] = ['central', 'forest-source', 'forest-endpoint', 'forest-hop', 'common', 'unusual', 'rare']

describe('Marks-Stay-In-Their-Radius: every mark, stroke and rings included, paints inside the word\'s radius, which is what pick hits', () => {
  it('keeps the paint of each kind, plain, selected, pressed or both, within the radius, and paints something', () => {
    const { layer, main } = mounted()
    let checked = 0
    for (const kind of ALL_KINDS) {
      for (const [selected, pressed] of [[false, false], [true, false], [false, true], [true, true]]) {
        for (const radius of [0.5, 1, 2, 3.3, 6, 15, 40]) {
          const n = node({ id: 'w', x: 100, y: 120, radius, kind, selected, pressed, lit: kind === 'forest-hop' })
          const log = drawLog(layer, main, { time: 0, nodes: [n], edges: [], glow: 'full' })
          const reach = paintReach(log, n.x, n.y)
          expect(reach, `${kind} selected=${selected} pressed=${pressed} r=${radius}`).toBeGreaterThan(0)
          expect(reach, `${kind} selected=${selected} pressed=${pressed} r=${radius}`).toBeLessThanOrEqual(radius + 1e-9)
          checked++
        }
      }
    }
    expect(checked).toBe(ALL_KINDS.length * 4 * 7)
  })
})

describe('Pressed-Ring-Shows-The-Wait: a word waiting out a double click shows a ring of its own, inside the word and unlike the selection ring', () => {
  const strokes = (log: unknown[][]) => {
    const out: string[] = []
    let colour = ''
    for (const e of log) {
      if (e[0] === '=' && e[1] === 'strokeStyle') colour = e[2] as string
      if (e[0] === 'stroke') out.push(colour)
    }
    return out
  }

  it('adds a ring to a pressed mark, in a colour that is not the selection gold, and holds it still over time', () => {
    const { layer, main } = mounted()
    for (const kind of ALL_KINDS) {
      const frameAt = (pressed: boolean, selected: boolean, time: number): Frame =>
        ({ time, nodes: [node({ id: 'w', x: 100, y: 120, radius: 9, kind, pressed, selected })], edges: [], glow: 'full' })
      const plain = strokes(drawLog(layer, main, frameAt(false, false, 0)))
      const pressed = drawLog(layer, main, frameAt(true, false, 0))
      const added = strokes(pressed).filter(c => !plain.includes(c))
      expect(added.length, kind).toBe(1)
      expect(added[0]).not.toBe(FOREST_COLOURS.live)
      expect(contrast(added[0], PAGE)).toBeGreaterThanOrEqual(3)
      // Both rings show on a word that is selected and pressed.
      const both = strokes(drawLog(layer, main, frameAt(true, true, 0)))
      expect(both).toContain(FOREST_COLOURS.live)
      expect(both).toContain(added[0])
      // No animation: the ring is the same at any time.
      for (const time of [16, 400, 98765]) expect(drawLog(layer, main, frameAt(true, false, time))).toEqual(pressed)
    }
  })

  it('outlines a pressed pill inside its box, in a colour that stands out from the pill', () => {
    const { layer, main } = mounted()
    for (const kind of ['central', 'forest-endpoint'] as NodeKind[]) {
      for (const lit of [false, true]) {
        const frameOf = (pressed: boolean): Frame => {
          const n = node({ id: 'w', label: 'pressing', x: 200, y: 200, radius: 5, kind, lit, pressed })
          const frame: Frame = { time: 0, nodes: [n], edges: [], glow: 'off' }
          placeLabels(frame, layer.measure, null, { viewport: { width: 800, height: 600 } })
          return frame
        }
        const plainFrame = frameOf(false)
        const box = plainFrame.nodes[0].labelBox!
        expect(box).not.toBeNull()
        // The label's calls only: the mark under the pill has its own pressed ring, tested above.
        const labelPart = (log: unknown[][]) => log.slice(log.findIndex(e => e[0] === 'arcTo') - 2)
        const plain = labelPart(drawLog(layer, main, plainFrame))
        const pressed = labelPart(drawLog(layer, main, frameOf(true)))
        const extra = strokes(pressed).filter(c => !strokes(plain).includes(c))
        expect(extra.length, `${kind} lit=${lit}`).toBe(1)
        expect(extra[0]).not.toBe(FOREST_COLOURS.live)
        expect(contrast(extra[0], kind === 'central' ? NODE_COLOURS.central : PLATE)).toBeGreaterThanOrEqual(3)
        // Every point of the pressed log's paths stays inside the label box.
        const points = pressed.filter(e => e[0] === 'moveTo' || e[0] === 'arcTo').flatMap(e => [[e[1], e[2]], ...(e[0] === 'arcTo' ? [[e[3], e[4]]] : [])]) as number[][]
        for (const [x, y] of points) {
          expect(x).toBeGreaterThanOrEqual(box.x)
          expect(x).toBeLessThanOrEqual(box.x + box.w)
          expect(y).toBeGreaterThanOrEqual(box.y)
          expect(y).toBeLessThanOrEqual(box.y + box.h)
        }
      }
    }
  })
})

describe('Labels-Paint-On-Top: every mark is painted, far to near, before any label', () => {
  it('paints each word\'s mark in the frame\'s order, and every label after the last mark', () => {
    const { layer, main } = mounted()
    const frame = richFrame(layer.measure)
    const log = drawLog(layer, main, frame)
    // A mark's calls are centred on its word: an arc or a rect about (x, y), or the diamond's top point.
    const owner = (e: unknown[]): number => frame.nodes.findIndex(n =>
      (e[0] === 'arc' && e[1] === n.x && e[2] === n.y) ||
      (e[0] === 'rect' && Math.abs((e[1] as number) + (e[3] as number) / 2 - n.x) < 1e-9 && Math.abs((e[2] as number) + (e[4] as number) / 2 - n.y) < 1e-9) ||
      (e[0] === 'moveTo' && n.kind === 'unusual' && e[1] === n.x && e[2] === n.y - n.radius))
    const firstAt = new Map<number, number>()
    let lastMark = -1
    log.forEach((e, i) => {
      const w = owner(e)
      if (w < 0) return
      if (!firstAt.has(w)) firstAt.set(w, i)
      lastMark = i
    })
    expect([...firstAt.keys()]).toEqual(frame.nodes.map((_, i) => i))
    const firstLabel = log.findIndex(e => e[0] === 'arcTo' || (e[0] === '=' && e[1] === 'font'))
    expect(firstLabel).toBeGreaterThan(0)
    expect(lastMark).toBeLessThan(firstLabel)
  })

  it('paints nothing at all for a word at zero opacity, rings and label included', () => {
    const { layer, main } = mounted()
    const empty = drawLog(layer, main, { time: 0, nodes: [], edges: [], glow: 'full' })
    for (const kind of ALL_KINDS) {
      const n = node({ id: 'gone', x: 50, y: 50, radius: 8, kind, opacity: 0, selected: true, pressed: true, labelBox: { x: 60, y: 40, w: 50, h: 20 } })
      expect(drawLog(layer, main, { time: 0, nodes: [n], edges: [], glow: 'full' }), kind).toEqual(empty)
    }
  })
})

describe('Pick-Follows-Paint: for any point, pick returns the word whose paint is on top', () => {
  // What the canvas puts on top at a point, from the order the tests above pin:
  // labels after every mark, and labels never overlap, so a label box holding the
  // point is on top; otherwise the last mark in frame order (far to near) whose
  // circle holds it, the circle being the bound every mark paints inside. Words
  // at zero opacity paint nothing. Edges count as inside, as in pick.ts.
  const inBox = (n: DrawNode, x: number, y: number) =>
    n.labelBox !== null && x >= n.labelBox.x && x <= n.labelBox.x + n.labelBox.w && y >= n.labelBox.y && y <= n.labelBox.y + n.labelBox.h
  const inCircle = (n: DrawNode, x: number, y: number) => (x - n.x) ** 2 + (y - n.y) ** 2 <= n.radius ** 2
  function onTop(frame: Frame, x: number, y: number): DrawNode | null {
    for (const n of frame.nodes) if (n.opacity > 0 && inBox(n, x, y)) return n
    let top: DrawNode | null = null
    for (const n of frame.nodes) if (n.opacity > 0 && inCircle(n, x, y)) top = n
    return top
  }

  function crowd(seed: number, count: number, measure: MeasureText): Frame {
    const rand = mulberry32(seed)
    const nodes: DrawNode[] = []
    for (let i = 0; i < count; i++) {
      const kind = ALL_KINDS[Math.floor(rand() * ALL_KINDS.length)]
      nodes.push(node({
        id: `w${i}`, label: 'ab'.repeat(1 + Math.floor(rand() * 5)), kind,
        x: rand() * 390, y: rand() * 700, radius: 2 + rand() * 16,
        // Coarse depths, so ties are common: pick breaks them by frame order, as the canvas paints.
        depth: Math.round(rand() * 12) * 25,
        opacity: rand() < 0.12 ? 0 : 0.2 + rand() * 0.7,
        labelOpacity: rand() < 0.12 ? 0 : 0.18 + rand() * 0.82,
        lit: kind.startsWith('forest') && rand() < 0.3,
        ghost: rand() < 0.15, selected: rand() < 0.05, pressed: rand() < 0.05,
      }))
    }
    nodes.sort((p, q) => q.depth - p.depth)
    nodes.forEach((n, i) => { n.index = i })
    const frame: Frame = { time: 0, nodes, edges: [], glow: 'off' }
    placeLabels(frame, measure, nodes[Math.floor(rand() * count)].id, { viewport: { width: 390, height: 700 } })
    return frame
  }

  it('agrees with what the canvas paints on top, over 150 crowded frames', () => {
    const { layer } = mounted()
    const seen = { label: 0, circle: 0, labelOverNearerCircle: 0, none: 0, tie: 0 }
    for (let seed = 1; seed <= 150; seed++) {
      const frame = crowd(seed, 40 + (seed % 5) * 20, layer.measure)
      const rand = mulberry32(seed * 7919)
      // Placement's half of the bargain: a box only for a word whose label is painted.
      for (const n of frame.nodes) if (n.labelBox) expect(n.opacity > 0 && (n.ghost || n.labelOpacity > 0), n.id).toBe(true)
      const points: number[][] = []
      for (const n of frame.nodes) {
        points.push([n.x, n.y], [n.x + n.radius * 0.95, n.y], [n.x, n.y - n.radius])
        const b = n.labelBox
        if (b) points.push([b.x + b.w / 2, b.y + b.h / 2], [b.x, b.y], [b.x + b.w, b.y + b.h], [b.x + 1, b.y + b.h / 2])
      }
      for (let k = 0; k < 200; k++) points.push([rand() * 390, rand() * 700])
      for (const [x, y] of points) {
        const want = onTop(frame, x, y)
        expect(pick(frame, x, y)?.id ?? null, `seed ${seed} at ${x},${y}`).toBe(want?.id ?? null)
        if (!want) seen.none++
        else if (inBox(want, x, y)) {
          seen.label++
          if (frame.nodes.some(n => n.opacity > 0 && n.depth < want.depth && inCircle(n, x, y))) seen.labelOverNearerCircle++
        } else {
          seen.circle++
          if (frame.nodes.some(n => n !== want && n.opacity > 0 && n.depth === want.depth && inCircle(n, x, y))) seen.tie++
        }
      }
    }
    // Each kind of answer really happened.
    for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(20)
  })
})

/** Each path the log fills or strokes, with its points and the colour it used, and each text anchor. */
function paintedPaths(log: unknown[][]) {
  const paths: Array<{ op: 'fill' | 'stroke'; colour: string; points: number[][] }> = []
  const texts: number[][] = []
  let points: number[][] = []
  let fill = ''
  let stroke = ''
  for (const e of log) {
    const v = e.slice(1) as number[]
    if (e[0] === '=' && e[1] === 'fillStyle') fill = String(e[2])
    else if (e[0] === '=' && e[1] === 'strokeStyle') stroke = String(e[2])
    else if (e[0] === 'beginPath') points = []
    else if (e[0] === 'moveTo' || e[0] === 'lineTo') points.push([v[0], v[1]])
    else if (e[0] === 'arcTo') points.push([v[0], v[1]], [v[2], v[3]])
    else if (e[0] === 'fill') paths.push({ op: 'fill', colour: fill, points })
    else if (e[0] === 'stroke') paths.push({ op: 'stroke', colour: stroke, points })
    else if (e[0] === 'fillText' || e[0] === 'strokeText') texts.push([v[1], v[2]])
  }
  return { paths, texts }
}

/** The globalAlpha in force at each stroke. */
function strokeAlphas(log: unknown[][]): number[] {
  let alpha = 1
  const out: number[] = []
  for (const e of log) {
    if (e[0] === '=' && e[1] === 'globalAlpha') alpha = e[2] as number
    if (e[0] === 'stroke') out.push(alpha)
  }
  return out
}

describe('Lines-Read-In-Depth: lines fade with their drawn ends, lit lines sit over the rest, and arrows point at a drawn word', () => {
  // Words at zero opacity paint nothing, so these logs hold only the lines.
  const unseen = (measure: MeasureText) => {
    const frame = richFrame(measure)
    for (const n of frame.nodes) n.opacity = 0
    return frame
  }

  it('fades a line with an end behind the viewer as if that end were the nearest word', () => {
    const { layer, main } = mounted()
    const base = unseen(layer.measure)
    const nearest = base.nodes.length - 1
    expect(base.nodes.every(n => n.depth >= base.nodes[nearest].depth)).toBe(true)
    let farther = 0
    for (let w = 0; w < base.nodes.length; w++) {
      const lineFrom = (a: number): Frame => ({ ...base, edges: [edge(base.nodes, a, w, { x1: 5, y1: 590 })] })
      const cut = strokeAlphas(drawLog(layer, main, lineFrom(-1)))
      expect(cut, base.nodes[w].id).toEqual(strokeAlphas(drawLog(layer, main, lineFrom(nearest))))
      if (base.nodes[w].depth > base.nodes[nearest].depth) {
        expect(cut[0]).toBeLessThan(base.edges[0].opacity)
        farther++
      }
    }
    expect(farther).toBeGreaterThan(5)
  })

  it('paints every lit line after every unlit one, whatever the frame\'s order', () => {
    const { layer, main } = mounted()
    const frame = unseen(layer.measure)
    // The frame lists lit lines before unlit ones, so list order alone would fail this.
    expect(frame.edges.findIndex(e => e.lit)).toBeLessThan(frame.edges.findLastIndex(e => !e.lit))
    const log = drawLog(layer, main, frame)
    const at = (e: DrawEdge) => log.findIndex((entry, i) => entry[0] === 'moveTo' && entry[1] === e.x1 && entry[2] === e.y1 && log[i + 1][0] === 'lineTo' && log[i + 1][1] === e.x2)
    const lit = frame.edges.filter(e => e.lit).map(at)
    const unlit = frame.edges.filter(e => !e.lit).map(at)
    expect([...lit, ...unlit].every(i => i >= 0)).toBe(true)
    expect(Math.min(...lit)).toBeGreaterThan(Math.max(...unlit))
  })

  it('draws an arrowhead only when word b is drawn', () => {
    const { layer, main } = mounted()
    const base = unseen(layer.measure)
    const fills = (b: number) => drawLog(layer, main, { ...base, edges: [edge(base.nodes, 0, 3, { b, arrow: 3.5, x2: 300, y2: 40 })] })
      .filter(e => e[0] === 'fill').length
    expect(fills(3)).toBe(1)
    expect(fills(-1)).toBe(0)
  })
})

describe('Labels-Keep-Their-Ring-Clear: a selected label draws inside its box less the ring, and a pill\'s glow sits behind it', () => {
  it('keeps every path and text of a selected label, bar the gold ring, inside the box less SELECT_RING', () => {
    const { layer, main } = mounted()
    let checked = 0
    for (const kind of ALL_KINDS) {
      const n = node({ id: 'chosen', label: 'chosen', x: 300, y: 300, radius: 4, kind, selected: true, mark: kind === 'forest-endpoint' ? '✦' : undefined })
      const frame: Frame = { time: 0, nodes: [n], edges: [], glow: 'off' }
      placeLabels(frame, layer.measure, null, { viewport: { width: 800, height: 600 } })
      const box = n.labelBox!
      expect(box, kind).not.toBeNull()
      // The label's calls only: the mark draws first, the same as with no label, and is held to its radius elsewhere.
      const log = drawLog(layer, main, frame)
      const markOnly = drawLog(layer, main, { ...frame, nodes: [{ ...n, labelBox: null }] }).slice(0, -1)
      expect(log.slice(0, markOnly.length)).toEqual(markOnly)
      const label = log.slice(markOnly.length)
      const { paths, texts } = paintedPaths(label)
      const inner = { x0: box.x + SELECT_RING, y0: box.y + SELECT_RING, x1: box.x + box.w - SELECT_RING, y1: box.y + box.h - SELECT_RING }
      const points = [...paths.filter(p => p.colour !== FOREST_COLOURS.live).flatMap(p => p.points), ...texts]
      expect(points.length, kind).toBeGreaterThan(0)
      for (const [x, y] of points) {
        expect(x, kind).toBeGreaterThanOrEqual(inner.x0)
        expect(x, kind).toBeLessThanOrEqual(inner.x1)
        expect(y, kind).toBeGreaterThanOrEqual(inner.y0)
        expect(y, kind).toBeLessThanOrEqual(inner.y1)
        checked++
      }
      expect(paths.some(p => p.colour === FOREST_COLOURS.live), kind).toBe(true)
    }
    expect(checked).toBeGreaterThan(ALL_KINDS.length * 2)
  })

  it('stamps each pill\'s glow before filling the pill, so the pill sits on top', () => {
    const { layer, main } = mounted()
    const log = drawLog(layer, main, richFrame(layer.measure, 'sprite'))
    const stamps = log.flatMap((e, i) => (e[0] === 'drawImage' ? [i] : []))
    expect(stamps.length).toBe(2)
    for (const i of stamps) {
      const fill = log.findIndex((e, j) => j > i && e[0] === 'fill')
      const text = log.findIndex((e, j) => j > i && e[0] === 'fillText')
      expect(fill).toBeGreaterThan(i)
      expect(fill).toBeLessThan(text)
    }
  })
})

/** Each fillText, with the state in force when it ran. */
function textsPainted(log: unknown[][]) {
  const state: Record<string, unknown> = { globalAlpha: 1 }
  const out: Array<{ text: string; x: number; y: number; font: string; fill: string; alpha: number; align: string; at: number }> = []
  log.forEach((e, at) => {
    if (e[0] === '=') state[e[1] as string] = e[2]
    else if (e[0] === 'fillText') {
      out.push({
        text: e[1] as string, x: e[2] as number, y: e[3] as number, at,
        font: String(state.font), fill: String(state.fillStyle), alpha: state.globalAlpha as number, align: String(state.textAlign),
      })
    }
  })
  return out
}

// --colour-forest-ground in styles/tokens.css.
const GROUND_INK = '#9fd9e6'

describe('Forest-Looks-The-Same: a lit line\'s grounds are painted in their box, a row at a time, on a dark plate with a branch bar', () => {
  it('paints each row centred in its box, in the ground font and colour, at full strength, after the marks', () => {
    const { layer, main } = mounted()
    const frame = richFrame(layer.measure)
    const lit = frame.edges.find(e => e.lit)!
    lit.label = ['slow to catch', 'and then stays alight for a very long while']
    lit.groundAt = { x: 420, y: 150, depth: 200 }
    placeLabels(frame, layer.measure, 'ghost', { viewport: { width: 800, height: 600 } })
    const box = lit.labelBox!
    const rows = lit.labelRows!
    expect(rows.length).toBeGreaterThan(2) // the long ground wrapped
    const log = drawLog(layer, main, frame)
    const painted = textsPainted(log).filter(t => rows.includes(t.text))
    expect(painted.map(t => t.text)).toEqual(rows)
    for (const t of painted) {
      expect([t.font, t.fill, t.alpha, t.align]).toEqual([GROUND.font, GROUND_INK, 1, 'center'])
      expect(t.x).toBeGreaterThan(box.x)
      expect(t.x).toBeLessThan(box.x + box.w)
      expect(t.y).toBeGreaterThan(box.y)
      expect(t.y).toBeLessThan(box.y + box.h)
    }
    // Rows run down the box, one row height apart.
    for (let k = 1; k < painted.length; k++) expect(painted[k].y - painted[k - 1].y).toBeCloseTo(GROUND.row, 6)
    // The plate and the bar fill inside the box, before any of its text.
    const { paths } = paintedPaths(log.slice(0, painted[0].at))
    const plate = paths.find(p => p.op === 'fill' && p.points.length > 0 && p.points.every(([x, y]) => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h))
    expect(plate?.colour).toBe('rgba(8, 18, 30, 0.94)')
    expect(log.slice(0, painted[0].at).some(e => e[0] === 'fillRect' && e[1] === box.x && e[3] === GROUND.bar)).toBe(true)
    // Labels sit over marks: the first row comes after the last mark (the near word's arc).
    const near = frame.nodes.find(n => n.id === 'near')!
    const lastMark = log.findLastIndex(e => e[0] === 'arc' && e[1] === near.x && e[2] === near.y)
    expect(painted[0].at).toBeGreaterThan(lastMark)
  })

  // Rule: the bar sits at the inline start of the box, as border-inline-start put it: the
  // left edge on a left-to-right page, the right edge on a right-to-left one.
  it('puts the bar on the right, with the rows centred beside it, on a right-to-left page', () => {
    const paintBar = (direction: 'ltr' | 'rtl') => {
      const { layer, main, host } = mounted()
      host.style.direction = direction
      document.body.appendChild(host)
      try {
        layer.resize(800, 600, 2) // the side is read when the layer is sized
        const frame = richFrame(layer.measure)
        const lit = frame.edges.find(e => e.lit)!
        lit.groundAt = { x: 420, y: 150, depth: 200 }
        placeLabels(frame, layer.measure, 'ghost', { viewport: { width: 800, height: 600 } })
        const box = lit.labelBox!
        const log = drawLog(layer, main, frame)
        const bar = log.find(e => e[0] === 'fillRect' && e[3] === GROUND.bar && e[4] === box.h)!
        const row = textsPainted(log).find(t => t.text === lit.labelRows![0])!
        return { box, barX: bar[1] as number, rowX: row.x }
      } finally {
        host.remove()
      }
    }
    const ltr = paintBar('ltr')
    expect(ltr.barX).toBe(ltr.box.x)
    expect(ltr.rowX).toBeCloseTo(ltr.box.x + GROUND.bar + (ltr.box.w - GROUND.bar) / 2, 6)
    const rtl = paintBar('rtl')
    expect(rtl.barX).toBeCloseTo(rtl.box.x + rtl.box.w - GROUND.bar, 6)
    expect(rtl.rowX).toBeCloseTo(rtl.box.x + (rtl.box.w - GROUND.bar) / 2, 6)
  })

  it('paints no grounds for a line with no box', () => {
    const { layer, main } = mounted()
    const frame = richFrame(layer.measure)
    const lit = frame.edges.find(e => e.lit)!
    lit.label = ['unseen ground']
    lit.groundAt = null
    placeLabels(frame, layer.measure, 'ghost', { viewport: { width: 800, height: 600 } })
    expect(textsPainted(drawLog(layer, main, frame)).some(t => t.text === 'unseen ground')).toBe(false)
  })
})

describe('Forest-Looks-The-Same: every label is painted at its own label opacity, a ghost\'s too', () => {
  it('paints a lit ghost, an unjudged word and a dropped word at the opacity the frame gives their labels', () => {
    const { layer, main } = mounted()
    const nodes = [
      node({ id: 'litghost', x: 200, y: 200, kind: 'forest-hop', lit: true, ghost: true, labelOpacity: 0.3 }),
      node({ id: 'hoveredghost', x: 400, y: 200, ghost: true, labelOpacity: 1 }),
      node({ id: 'unjudged', x: 200, y: 400, kind: 'forest-hop', pending: true, labelOpacity: 0.75 }),
      node({ id: 'dropped', x: 400, y: 400, kind: 'forest-hop', fading: true, labelOpacity: 0.4 }),
    ]
    const frame: Frame = { time: 0, nodes, edges: [], glow: 'off' }
    placeLabels(frame, layer.measure, 'hoveredghost', { viewport: { width: 800, height: 600 } })
    expect(nodes.every(n => n.labelBox)).toBe(true)
    const alphas = new Map(textsPainted(drawLog(layer, main, frame)).map(t => [t.text, t.alpha]))
    for (const n of nodes) expect(alphas.get(n.label), n.id).toBe(n.labelOpacity)
  })
})

describe('Forest-Looks-The-Same: a spark thrown along an unjudged line is painted where it has run to, and does not flicker with the line', () => {
  it('paints a dot at each spark\'s share of the line, in the spark colour, as strong whatever the flicker', () => {
    const { layer, main } = mounted()
    const nodes = [node({ id: 'from', x: 100, y: 100, depth: 100 }), node({ id: 'to', x: 500, y: 300, depth: 100 })]
    const paint = (flicker: number, sparks?: number[]) => {
      const e = edge(nodes, 0, 1, { colour: FOREST_COLOURS.spark, opacity: 0.6, width: 1.1, flicker, sparks })
      return drawLog(layer, main, { time: 0, nodes, edges: [e], glow: 'off' })
    }
    const dotsOf = (log: unknown[][]) => {
      let alpha = 1
      let fill = ''
      const dots: Array<{ x: number; y: number; alpha: number; fill: string }> = []
      for (const e of log) {
        if (e[0] === '=' && e[1] === 'globalAlpha') alpha = e[2] as number
        if (e[0] === '=' && e[1] === 'fillStyle') fill = String(e[2])
        // Word marks are arcs too: count only the arcs off both words.
        if (e[0] === 'arc' && !nodes.some(n => n.x === e[1] && n.y === e[2])) dots.push({ x: e[1] as number, y: e[2] as number, alpha, fill })
      }
      return dots
    }
    expect(dotsOf(paint(0.5))).toEqual([])
    const dim = dotsOf(paint(0.1, [0.25, 0.6]))
    const bright = dotsOf(paint(1, [0.25, 0.6]))
    expect(dim.map(d => [d.x, d.y])).toEqual([[200, 150], [340, 220]])
    expect(dim.every(d => d.fill === FOREST_COLOURS.spark)).toBe(true)
    expect(dim.map(d => d.alpha)).toEqual(bright.map(d => d.alpha))
    expect(dim[0].alpha).toBeGreaterThan(0.6)
  })
})

describe('Polish: label scale and fade, the home crown and the loading ring', () => {
  const view = { viewport: { width: 800, height: 600 } }
  const placed = (layer: CanvasLayer, n: DrawNode, over: Partial<Frame> = {}): Frame => {
    const frame: Frame = { time: 0, nodes: [n], edges: [], glow: 'off', ...over }
    placeLabels(frame, layer.measure, null, view)
    return frame
  }
  const alphasAt = (log: unknown[][], call: string) => {
    let alpha = 1
    const seen: number[] = []
    for (const e of log) {
      if (e[0] === '=' && e[1] === 'globalAlpha') alpha = e[2] as number
      if (e[0] === call) seen.push(alpha)
    }
    return seen
  }

  it('draws a label at its scale by scaling the canvas about the placed box, and puts the transform back', () => {
    const { layer, main } = mounted(800, 600, 2)
    const n = node({ id: 'word', x: 300, y: 300, labelScale: 0.5 })
    const frame = placed(layer, n)
    const log = drawLog(layer, main, frame)
    const box = n.labelBox!
    const transforms = log.filter(e => e[0] === 'setTransform')
    // The frame's own, the label's, then back to the frame's.
    expect(transforms).toEqual([
      ['setTransform', 2, 0, 0, 2, 0, 0],
      ['setTransform', 1, 0, 0, 1, 2 * box.x, 2 * box.y],
      ['setTransform', 2, 0, 0, 2, 0, 0],
    ])
    // Inside the scaled space the text sits in a box of the style's own size.
    const text = log.find(e => e[0] === 'fillText' && e[1] === 'word')!
    expect(text[2]).toBeCloseTo(box.w / 0.5 - LABEL_STYLES.common.padX, 9)
    expect(text[3]).toBeCloseTo(LABEL_STYLES.common.height / 2, 9)
  })

  it('a label at scale 1 is drawn with no transform of its own', () => {
    const { layer, main } = mounted()
    const log = drawLog(layer, main, placed(layer, node({ id: 'word', x: 300, y: 300, labelScale: 1 })))
    expect(log.filter(e => e[0] === 'setTransform').length).toBe(1)
  })

  it('a label is drawn at its opacity times its fade, and not at all at a fade of 0', () => {
    const { layer, main } = mounted()
    const half = node({ id: 'word', x: 300, y: 300, labelOpacity: 0.8, labelFade: 0.5 })
    expect(alphasAt(drawLog(layer, main, placed(layer, half)), 'fillText')).toEqual([0.4])
    const gone = node({ id: 'word', x: 300, y: 300, labelFade: 0 })
    expect(drawLog(layer, main, placed(layer, gone)).some(e => e[0] === 'fillText')).toBe(false)
  })

  it('the home word wears a crown over its pill, and no other word does', () => {
    const { layer, main } = mounted()
    const pathsAbove = (n: DrawNode) => {
      const frame = placed(layer, n)
      const top = n.labelBox!.y
      const log = drawLog(layer, main, frame)
      return log.filter(e => e[0] === 'lineTo' && (e[2] as number) < top).length
    }
    const home = node({ id: 'home', x: 400, y: 300, kind: 'central', colour: NODE_COLOURS.central, home: true })
    expect(pathsAbove(home)).toBeGreaterThan(3)
    const twin = node({ id: 'home', x: 400, y: 300, kind: 'central', colour: NODE_COLOURS.central, home: false })
    expect(pathsAbove(twin)).toBe(0)
  })

  it('a loading word gets a ring outside its mark that turns with time; a word that is not loading gets none', () => {
    const { layer, main } = mounted()
    const arcsOutside = (n: DrawNode, time: number, reducedMotion = false) =>
      drawLog(layer, main, placed(layer, n, { time, reducedMotion }))
        .filter(e => e[0] === 'arc' && (e[3] as number) > n.radius)
        .map(e => e.slice(1))
    const loading = node({ id: 'word', x: 300, y: 300, radius: 4, loading: true })
    const early = arcsOutside(loading, 100)
    const later = arcsOutside(loading, 400)
    expect(early.length).toBeGreaterThanOrEqual(3)
    expect(later).not.toEqual(early)
    expect(arcsOutside(node({ id: 'word', x: 300, y: 300, radius: 4, loading: false }), 100)).toEqual([])
    // Reduced motion: a ring that says the same thing and does not move.
    const still = arcsOutside(loading, 100, true)
    expect(still.length).toBe(1)
    expect(arcsOutside(loading, 400, true)).toEqual(still)
  })

  it('a loading pill word runs a dashed outline round its pill, since the pill covers its mark', () => {
    const { layer, main } = mounted()
    const n = node({ id: 'end', x: 300, y: 300, kind: 'forest-endpoint', colour: FOREST_COLOURS.endpoint, loading: true })
    const log = drawLog(layer, main, placed(layer, n, { time: 500 }))
    const dashes = log.filter(e => e[0] === 'setLineDash').map(e => (e[1] as number[]).length)
    expect(dashes).toContain(2)
    // Dashes are switched off again, so nothing drawn later is dashed.
    expect(dashes[dashes.length - 1]).toBe(0)
  })
})
