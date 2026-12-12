// Test support for mf-force-graph: a layout with known positions, frames run by
// hand and a recording 2D context, so unit and contract tests need no Rust, no
// real canvas and no real animation frames. Not imported by the app.

import type { GraphLink, GraphNode } from '@/graph/types'
import type { LayoutOptions } from '@/graph/layout'
import { resolveEndpoint } from '@/graph/transform'
import type { CanvasGraphDeps, GraphLayout, MfForceGraph } from '../mf-force-graph'
import '../mf-force-graph'

export interface FakeLayout extends GraphLayout {
  options: LayoutOptions | null
  setGraphCalls: number
  ticks: number
  heldCount: number
  releases: string[]
}

/**
 * The central word sits at the origin; every other word on a ring round it in
 * the z = 0 plane, 30 units out per order (staggered over three rings), spread
 * by its place in the list. Words
 * keep their place across setGraph, as the real layout keeps settled words. Each
 * change runs `ticks` steps, the last of which returns false.
 */
export function fakeLayout(ticks = 3): FakeLayout {
  let ids: string[] = []
  let index = new Map<string, number>()
  let pos = new Float32Array(0)
  let left = 0
  let lastLinks = ''
  const layout: FakeLayout = {
    options: null,
    setGraphCalls: 0,
    ticks: 0,
    heldCount: 0,
    releases: [],
    holdOnArrival: false,
    setGraph(nodes: readonly GraphNode[], links: readonly GraphLink[]) {
      const linkKey = JSON.stringify(links.map(l => [resolveEndpoint(l.source), resolveEndpoint(l.target)]))
      const sameWords = nodes.length === ids.length && nodes.every(n => index.has(n.id))
      if (sameWords && linkKey === lastLinks) return
      layout.setGraphCalls++
      const old = { index, pos }
      const survivors = nodes.filter(n => old.index.has(n.id)).length
      ids = nodes.map(n => n.id)
      index = new Map(ids.map((id, i) => [id, i]))
      pos = new Float32Array(3 * ids.length)
      const ring = nodes.filter(n => n.relationType !== 'central')
      nodes.forEach((n, i) => {
        const o = old.index.get(n.id)
        if (o !== undefined) {
          pos.set(old.pos.subarray(3 * o, 3 * o + 3), 3 * i)
        } else if (n.relationType !== 'central') {
          const k = ring.indexOf(n)
          const angle = (2 * Math.PI * k) / Math.max(1, ring.length)
          // Three staggered rings per order, so neighbours on screen keep apart.
          const r = 30 * Math.max(1, n.order) * (1 + 0.5 * (k % 3))
          pos.set([r * Math.cos(angle), r * Math.sin(angle), 0], 3 * i)
        }
      })
      if (layout.holdOnArrival && survivors > 0 && survivors < nodes.length) layout.heldCount = survivors
      lastLinks = linkKey
      left = ticks
    },
    tick() {
      if (left <= 0) return false
      left--
      layout.ticks++
      return left > 0
    },
    positions: () => pos,
    indexOf: id => index.get(id) ?? -1,
    releaseHeld(why = 'asked') {
      layout.releases.push(why)
      layout.heldCount = 0
    },
    get size() { return ids.length },
  }
  return layout
}

/** Animation frames run by hand: `run` calls the waiting callbacks, oldest first. */
export interface Frames {
  request(cb: FrameRequestCallback): number
  cancel(id: number): void
  /** Every requestFrame call so far. */
  readonly requested: number
  readonly pending: number
  run(count?: number): void
  /** Runs frames until none is asked for; fails past `limit`. Returns how many ran. */
  runUntilIdle(limit?: number): number
  /** Runs frames until none is asked for or `max` have run, whichever is first.
   *  On the harness clock forest motion settles a quiet window and an ease after
   *  the last change, well inside the default cap; a test that passes its own
   *  `now` freezes time for the frames, so its sparks, fades and motion ask for
   *  ever and only the cap stops them. Returns how many ran. */
  settle(max?: number): number
}

export function manualFrames(clock?: { t: number }, stepMs = 16): Frames {
  let next = 1
  let requested = 0
  const queue = new Map<number, FrameRequestCallback>()
  const frames: Frames = {
    request(cb) {
      requested++
      const id = next++
      queue.set(id, cb)
      return id
    },
    cancel: id => { queue.delete(id) },
    get requested() { return requested },
    get pending() { return queue.size },
    run(count = 1) {
      for (let i = 0; i < count && queue.size > 0; i++) {
        const [id, cb] = queue.entries().next().value!
        queue.delete(id)
        if (clock) clock.t += stepMs
        cb(clock?.t ?? 0)
      }
    },
    runUntilIdle(limit = 2000) {
      let ran = 0
      while (queue.size > 0) {
        if (++ran > limit) throw new Error(`frames still asked for after ${limit}`)
        frames.run(1)
      }
      return ran
    },
    settle(max = 600) {
      let ran = 0
      while (queue.size > 0 && ran < max) {
        frames.run(1)
        ran++
      }
      return ran
    },
  }
  return frames
}

export interface Recording {
  ctx: CanvasRenderingContext2D
  texts: string[]
  draws: number
  /** Times the canvas was sized, which wipes it. */
  wipes: number
  /** Draws since the last wipe: 0 means the canvas is blank. */
  sinceWipe: number
}

/** A 2D context that answers measureText and records the text drawn. `onDraw` runs as each draw starts. */
export function recordingContext(onDraw?: () => void): Recording {
  const state: Record<string, unknown> = {}
  const out: Recording = { ctx: null as unknown as CanvasRenderingContext2D, texts: [], draws: 0, wipes: 0, sinceWipe: 0 }
  out.ctx = new Proxy({}, {
    get(_t, p: string) {
      if (p === 'measureText') return (s: string) => ({ width: s.length * 7 })
      if (p === 'createRadialGradient' || p === 'createLinearGradient') return () => ({ addColorStop() {} })
      if (p === 'fillText') return (s: string) => { out.texts.push(s) }
      if (p === 'clearRect') return () => { out.draws++; out.sinceWipe++; out.texts.length = 0; onDraw?.() }
      if (p in state) return state[p]
      return () => {}
    },
    set(_t, p: string, v) {
      state[p] = v
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  return out
}

/** Setting a canvas's width or height clears it, as browsers do: count it as a wipe. */
function watchWipes(canvas: HTMLCanvasElement, out: Recording): void {
  for (const key of ['width', 'height'] as const) {
    const real = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, key)!
    Object.defineProperty(canvas, key, {
      configurable: true,
      get() { return real.get!.call(this) },
      set(v: number) {
        real.set!.call(this, v)
        out.wipes++
        out.sinceWipe = 0
      },
    })
  }
}

export interface Mounted {
  el: MfForceGraph
  layout: FakeLayout
  frames: Frames
  clock: { t: number }
  drawn: Recording
  stage: HTMLElement
}

export const VIEW = { width: 800, height: 600 }

/**
 * Mounts the element with the fakes, sets `props` before it connects, waits for
 * the layout and runs frames until it rests. The stage reports an 800 by 600 box
 * at the page's origin, so client and element coordinates agree.
 */
export async function mountCanvasGraph(
  props: Partial<MfForceGraph> = {},
  opts: {
    ticks?: number
    fonts?: EventTarget | null
    createLayout?: CanvasGraphDeps['createLayout']
    settle?: boolean
    waitForLayout?: boolean
    /** Over the harness's own fakes. */
    deps?: Partial<CanvasGraphDeps>
    /** Runs as each draw starts, with the clock, so a test can make drawing cost time. */
    onDraw?: (clock: { t: number }) => void
    /** The fake layout is built only once this settles: the element stays loading till then. */
    gate?: Promise<void>
  } = {},
): Promise<Mounted> {
  const layout = fakeLayout(opts.ticks ?? 3)
  const clock = { t: 1000 }
  const frames = manualFrames(clock)
  const drawn = recordingContext(() => opts.onDraw?.(clock))
  const el = document.createElement('mf-force-graph') as MfForceGraph
  el.deps = {
    createLayout: opts.createLayout ?? (async (o: LayoutOptions) => {
      if (opts.gate) await opts.gate
      layout.options = o
      layout.holdOnArrival = o.holdOnArrival ?? false
      return layout
    }),
    context: canvas => {
      watchWipes(canvas, drawn)
      return drawn.ctx
    },
    makeCanvas: () => ({ canvas: {} as CanvasImageSource, ctx: recordingContext().ctx }),
    fonts: opts.fonts ?? null,
    requestFrame: frames.request,
    cancelFrame: frames.cancel,
    now: () => clock.t,
    pixelRatio: () => 1,
    timing: false,
    ...opts.deps,
  }
  Object.assign(el, props)
  document.body.appendChild(el)
  await el.updateComplete
  const stage = el.shadowRoot!.querySelector('.stage') as HTMLElement
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: VIEW.width, height: VIEW.height, right: VIEW.width, bottom: VIEW.height, x: 0, y: 0, toJSON: () => ({}) })
  if (opts.waitForLayout === false || opts.gate) return { el, layout, frames, clock, drawn, stage }
  await el.__test_ready
  await el.updateComplete
  if (opts.settle !== false) frames.settle()
  return { el, layout, frames, clock, drawn, stage }
}

/** Where a drawn word is on screen, from the last frame. */
export function screenOf(el: MfForceGraph, id: string): { x: number; y: number } {
  const n = el.__test_frame?.nodes.find(d => d.id === id)
  if (!n) throw new Error(`"${id}" is not in the last frame`)
  return { x: n.x, y: n.y }
}

type PointerKind = 'mouse' | 'touch' | 'pen'

export function pointer(target: EventTarget, type: string, x: number, y: number, kind: PointerKind = 'mouse', extra: PointerEventInit = {}): PointerEvent {
  const e = new PointerEvent(type, {
    pointerId: kind === 'mouse' ? 1 : 7, pointerType: kind, clientX: x, clientY: y,
    bubbles: true, cancelable: true, isPrimary: true, button: 0, buttons: type === 'pointerdown' ? 1 : 0, ...extra,
  })
  target.dispatchEvent(e)
  return e
}

export function tapAt(stage: EventTarget, x: number, y: number, kind: PointerKind = 'mouse'): void {
  pointer(stage, 'pointerdown', x, y, kind)
  pointer(stage, 'pointerup', x, y, kind)
}
