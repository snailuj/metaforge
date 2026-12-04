// Contract-Is-Unchanged: each property, focusNode and each of the six events
// behaves the same under both renderers. One suite, two drivers: the old
// element on a mocked 3d-force-graph, the new one on a fake layout and a
// recording canvas. Each case drives the same input through both and asserts
// the same observable output.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { GraphData, GraphLink, GraphNode, Rarity, RelationType } from '@/graph/types'
import type { ForestResponse } from '@/types/api'
import { composeForest, forestToGraph, pathKey, type ForestOverlay } from '@/graph/forest'
import { resolveEndpoint } from '@/graph/transform'
import { pick, pickEdge } from '@/graph/pick'
import type { LabelSizeConfig } from '@/graph/label-layer'
import patienceForest from '@/fixtures/forest-patience.json'
import { mountCanvasGraph, pointer, tapAt, VIEW, type Mounted } from './testing/canvas-graph-harness'

// --- The old renderer's library, mocked as its own suite mocks it ---

let lastArgs: Record<string, unknown[]> = {}
let calls: Record<string, number> = {}
let fed: { nodes: GraphNode[]; links: GraphLink[] } = { nodes: [], links: [] }
const camera = { position: { x: 0, y: 0, z: 100 } }
const controls = {
  enableDamping: false, dampingFactor: 0, target: { x: 0, y: 0, z: 0 },
  domElement: document.createElement('div'), _pointers: [] as number[], _onPointerUp: () => {},
  addEventListener: () => {},
}
const chainable: Record<string, unknown> = new Proxy({}, {
  get: (_t, prop: string) => {
    if (prop === 'graphData') {
      return (data?: { nodes: GraphNode[]; links: GraphLink[] }) => {
        if (data === undefined) return fed
        // The library places every word during its warm-up; words keep their places.
        data.nodes.forEach((n, i) => {
          if (n.x === undefined) Object.assign(n, { x: 10 * (i + 1), y: 5 * i, z: -3 * i })
        })
        fed = data
        return chainable
      }
    }
    if (prop === 'camera') return () => camera
    if (prop === 'controls') return () => controls
    return (...args: unknown[]) => {
      if (args.length) lastArgs[prop] = args
      calls[prop] = (calls[prop] ?? 0) + 1
      return chainable
    }
  },
})
vi.mock('3d-force-graph', () => ({ default: () => () => chainable }))
vi.mock('three/addons/renderers/CSS2DRenderer.js', () => ({
  CSS2DRenderer: vi.fn().mockImplementation(function () {
    return { domElement: document.createElement('div'), setSize: vi.fn(), render: vi.fn() }
  }),
  CSS2DObject: vi.fn().mockImplementation(function (el?: HTMLElement) {
    return {
      element: el ?? document.createElement('div'), isCSS2DObject: true, visible: true,
      position: { x: 0, y: 0, z: 0, set() {} },
      center: { x: 0.5, y: 0.5, set() {} },
    }
  }),
}))
import { MfForceGraph } from './mf-force-graph'

// --- What both drivers offer ---

interface Props {
  graphData: GraphData
  hiddenRarities: Set<Rarity>
  hiddenRelations: ReadonlySet<RelationType>
  forest: ForestOverlay | null
  forestVisible: boolean
  forestLit: ReadonlySet<string> | null
  forestSelectedId: string | null
  loading: boolean
  holdOnArrival: boolean
  viewportWidth: number
  labelSize: LabelSizeConfig | null
}
type Graph = HTMLElement & Props & { focusNode(id: string): boolean; updateComplete: Promise<boolean> }
type Kind = 'mouse' | 'touch'

interface Driver {
  el: Graph
  set(props: Partial<Props>): Promise<void>
  /** Ids of the words on screen. */
  shown(): string[]
  /** "source>target" of the lines on screen. */
  linksShown(): string[]
  lit(): string[]
  selected(): string[]
  /** Words held still for an arrival. */
  held(): number
  /** The word the camera centres on, once any flight has ended. */
  centredOn(): string | null
  /** CSS pixels left clear round the graph by a framing since the last disturb(), or null if none. */
  framedPadding(): number | null
  /** The player moves the camera away from any framing. */
  disturb(): void
  click(id: string, kind?: Kind): void
  doubleClick(id: string): void
  rightClick(id: string): void
  hover(id: string | null, kind?: Kind): void
  hoverLink(source: string, target: string): void
  clickLink(source: string, target: string): void
  clickBackground(): void
  wait(ms: number): Promise<void>
  /** A driver made with `loading` builds its graph now; otherwise nothing. */
  finishLoading(): Promise<void>
  remove(): void
}

interface MakeOptions {
  /** Hand the element to the test before its graph is ready to draw. */
  loading?: boolean
}

const byId = (el: Graph, id: string) => el.graphData.nodes.find(n => n.id === id)!
const linkOf = (el: Graph, source: string, target: string) =>
  el.graphData.links.find(l => l.metaphor && l.metaphor.forestSource === source && l.metaphor.forestTarget === target)!
const linkName = (l: GraphLink) => `${resolveEndpoint(l.source)}>${resolveEndpoint(l.target)}`

// The old renderer has nothing to load: once rendered, its graph is ready.
async function oldDriver(props: Partial<Props>, _opts: MakeOptions = {}): Promise<Driver> {
  const el = new MfForceGraph() as unknown as Graph
  Object.assign(el, props)
  document.body.appendChild(el)
  await el.updateComplete
  const fn = <T,>(name: string) => lastArgs[name][0] as T
  const visible = (n: unknown) => fn<(n: unknown) => boolean>('nodeVisibility')(n)
  const label = (n: GraphNode) => (fn<(n: unknown) => { element: HTMLElement }>('nodeThreeObject')(n)).element
  const shownNodes = () => el.graphData.nodes.filter(visible)
  const container = () => el.shadowRoot!.querySelector('#graph-container')!
  const notePointer = (kind: Kind) => container().dispatchEvent(Object.assign(new Event('pointermove', { bubbles: true }), { pointerType: kind }))
  return {
    el,
    async set(p) {
      Object.assign(el, p)
      await el.updateComplete
    },
    shown: () => shownNodes().map(n => n.id).sort(),
    linksShown: () => el.graphData.links
      // The library hands links to the predicate with their ends resolved to words.
      .filter(l => fn<(l: unknown) => boolean>('linkVisibility')({ ...l, source: byId(el, resolveEndpoint(l.source)), target: byId(el, resolveEndpoint(l.target)) }))
      .map(linkName).sort(),
    lit: () => shownNodes().filter(n => label(n).hasAttribute('data-lit')).map(n => n.id).sort(),
    selected: () => shownNodes().filter(n => label(n).hasAttribute('data-selected')).map(n => n.id).sort(),
    held: () => (fed.nodes as Array<GraphNode & { fx?: number }>).filter(n => n.fx !== undefined).length,
    centredOn() {
      const to = lastArgs.cameraPosition?.[1] as { x: number; y: number; z: number } | undefined
      return to ? fed.nodes.find(n => n.x === to.x && n.y === to.y && n.z === to.z)?.id ?? null : null
    },
    framedPadding: () => (lastArgs.zoomToFit ? lastArgs.zoomToFit[1] as number : null),
    disturb() {
      delete lastArgs.zoomToFit
    },
    click(id, kind = 'mouse') {
      // A pointer reaches a word before it clicks it; the library reports the hover first.
      notePointer(kind)
      fn<(n: unknown) => void>('onNodeHover')(byId(el, id))
      fn<(n: unknown) => void>('onNodeClick')(byId(el, id))
      vi.advanceTimersByTime(300)
    },
    doubleClick(id) {
      notePointer('mouse')
      fn<(n: unknown) => void>('onNodeHover')(byId(el, id))
      fn<(n: unknown) => void>('onNodeClick')(byId(el, id))
      fn<(n: unknown) => void>('onNodeClick')(byId(el, id))
      vi.advanceTimersByTime(300)
    },
    rightClick(id) {
      fn<(n: unknown, e: MouseEvent) => void>('onNodeRightClick')(byId(el, id), new MouseEvent('contextmenu', { cancelable: true }))
    },
    hover(id, kind = 'mouse') {
      notePointer(kind)
      fn<(n: unknown) => void>('onNodeHover')(id ? byId(el, id) : null)
    },
    hoverLink(source, target) {
      notePointer('mouse')
      fn<(l: unknown) => void>('onLinkHover')(linkOf(el, source, target))
    },
    clickLink(source, target) {
      notePointer('mouse')
      fn<(n: unknown) => void>('onNodeHover')(null)
      fn<(l: unknown) => void>('onLinkHover')(linkOf(el, source, target))
      fn<(l: unknown) => void>('onLinkClick')(linkOf(el, source, target))
    },
    clickBackground() {
      notePointer('mouse')
      fn<(n: unknown) => void>('onNodeHover')(null)
      fn<(l: unknown) => void>('onLinkHover')(null)
      fn<(e: MouseEvent) => void>('onBackgroundClick')(new MouseEvent('click', { clientX: -50, clientY: -50 }))
    },
    async wait(ms) {
      vi.advanceTimersByTime(ms)
      await el.updateComplete
    },
    async finishLoading() {},
    remove: () => el.remove(),
  }
}

async function newDriver(props: Partial<Props>, opts: MakeOptions = {}): Promise<Driver> {
  let open = () => {}
  const gate = opts.loading ? new Promise<void>(resolve => { open = resolve }) : undefined
  const m: Mounted = await mountCanvasGraph(props, { gate })
  const el = m.el as unknown as Graph
  const frame = () => m.el.__test_frame!
  const settle = () => { m.frames.settle() }
  /** A point that picks this word: its label if it has one, else its mark. */
  const pointOf = (id: string, slop = 0) => {
    const n = frame().nodes.find(d => d.id === id)
    if (!n) throw new Error(`"${id}" is not drawn`)
    const b = n.labelBox
    const tries = b ? [{ x: b.x + b.w / 2, y: b.y + b.h / 2 }, { x: n.x, y: n.y }] : [{ x: n.x, y: n.y }]
    const at = tries.find(p => pick(frame(), p.x, p.y, slop)?.id === id)
    if (!at) throw new Error(`no point picks "${id}"`)
    return at
  }
  /** A point on a forest line that no word or label covers. */
  const pointOnLink = (source: string, target: string) => {
    const links = el.graphData.links
    const link = linkOf(el, source, target)
    const e = frame().edges.find(d => links[d.link] === link)
    if (!e) throw new Error(`the line ${source} to ${target} is not drawn`)
    for (let t = 0.1; t < 0.95; t += 0.05) {
      const p = { x: e.x1 + (e.x2 - e.x1) * t, y: e.y1 + (e.y2 - e.y1) * t }
      if (!pick(frame(), p.x, p.y, 0) && pickEdge(frame(), p.x, p.y, 3, d => !!links[d.link]?.metaphor) === e) return p
    }
    throw new Error(`no clear point on the line ${source} to ${target}`)
  }
  /** The mouse arrives, and the next frame picks what it is over. */
  const moveTo = (p: { x: number; y: number }) => {
    pointer(m.stage, 'pointermove', p.x, p.y)
    settle()
  }
  const emptyPoint = () => {
    for (let y = 8; y < VIEW.height; y += 13) {
      for (let x = 8; x < VIEW.width; x += 13) {
        if (!pick(frame(), x, y, 22) && !pickEdge(frame(), x, y, 11)) return { x, y }
      }
    }
    throw new Error('no empty point on screen')
  }
  return {
    el,
    async set(p) {
      Object.assign(el, p)
      await el.updateComplete
      settle()
    },
    shown: () => frame().nodes.map(n => n.id).sort(),
    linksShown: () => frame().edges.map(e => linkName(el.graphData.links[e.link])).sort(),
    lit: () => frame().nodes.filter(n => n.lit).map(n => n.id).sort(),
    selected: () => frame().nodes.filter(n => n.selected).map(n => n.id).sort(),
    held: () => m.layout.heldCount,
    centredOn() {
      settle()
      return frame().nodes.find(n => Math.hypot(n.x - VIEW.width / 2, n.y - VIEW.height / 2) < 0.5)?.id ?? null
    },
    framedPadding() {
      settle()
      const shown = frame().nodes.filter(n => !n.ghost)
      const reach = Math.max(...shown.map(n => Math.hypot(n.x - VIEW.width / 2, n.y - VIEW.height / 2)))
      const centred = shown.some(n => Math.hypot(n.x - VIEW.width / 2, n.y - VIEW.height / 2) < 0.5)
      return centred ? Math.round(Math.min(VIEW.width, VIEW.height) / 2 - reach) : null
    },
    disturb() {
      pointer(m.stage, 'pointerdown', 400, 300)
      pointer(m.stage, 'pointermove', 520, 360, 'mouse', { buttons: 1 })
      pointer(m.stage, 'pointerup', 520, 360)
      settle()
    },
    click(id, kind = 'mouse') {
      const p = pointOf(id, kind === 'touch' ? 22 : 0)
      if (kind === 'mouse') moveTo(p)
      tapAt(m.stage, p.x, p.y, kind)
      vi.advanceTimersByTime(300)
      settle()
    },
    doubleClick(id) {
      const p = pointOf(id)
      moveTo(p)
      tapAt(m.stage, p.x, p.y)
      tapAt(m.stage, p.x, p.y)
      vi.advanceTimersByTime(300)
      settle()
    },
    rightClick(id) {
      const p = pointOf(id)
      m.stage.dispatchEvent(new MouseEvent('contextmenu', { clientX: p.x, clientY: p.y, bubbles: true, cancelable: true }))
    },
    hover(id, kind = 'mouse') {
      const p = id ? pointOf(id) : emptyPoint()
      if (kind === 'touch') tapAt(m.stage, p.x, p.y, 'touch')
      else pointer(m.stage, 'pointermove', p.x, p.y)
      settle()
    },
    hoverLink(source, target) {
      const p = pointOnLink(source, target)
      pointer(m.stage, 'pointermove', p.x, p.y)
      settle()
    },
    clickLink(source, target) {
      const p = pointOnLink(source, target)
      moveTo(p)
      tapAt(m.stage, p.x, p.y)
      settle()
    },
    clickBackground() {
      const p = emptyPoint()
      moveTo(p)
      tapAt(m.stage, p.x, p.y)
      settle()
    },
    async wait(ms) {
      vi.advanceTimersByTime(ms)
      await el.updateComplete
      settle()
    },
    async finishLoading() {
      open()
      await m.el.__test_ready
      await m.el.updateComplete
      settle()
    },
    remove: () => m.el.remove(),
  }
}

// --- The graph both renderers are given ---

const thesaurus = (): GraphData => ({
  nodes: [
    { id: 'patience', word: 'patience', relationType: 'central', val: 8, order: 0, rarity: 'common' },
    // Ids that differ from their words, so a renderer that sends one for the
    // other is caught. patience and escapement are forest words too, which the
    // forest finds by bare-word id.
    { id: 'syn:forbearance', word: 'forbearance', relationType: 'synonym', val: 4, order: 1, rarity: 'rare' },
    { id: 'syn:tolerance', word: 'tolerance', relationType: 'synonym', val: 4, order: 1, rarity: 'common' },
    { id: 'sim:calm', word: 'calm', relationType: 'similar', val: 2, order: 1 },
    { id: 'escapement', word: 'escapement', relationType: 'similar', val: 2, order: 1, rarity: 'rare' },
  ],
  links: [
    { source: 'patience', target: 'syn:forbearance', relationType: 'synonym', order: 1 },
    { source: 'patience', target: 'syn:tolerance', relationType: 'synonym', order: 1 },
    { source: 'patience', target: 'sim:calm', relationType: 'similar', order: 1 },
    { source: 'patience', target: 'escapement', relationType: 'similar', order: 1 },
  ],
})
const withForest = () => composeForest(thesaurus(), forestToGraph(patienceForest as ForestResponse))
const endpoint = (id: string) => (patienceForest as ForestResponse).endpoints.find(e => e.id === id)!

const drivers = [['old renderer (mf-force-graph)', oldDriver], ['new renderer (mf-canvas-graph)', newDriver]] as const

function listen(el: EventTarget) {
  const seen: Array<[string, unknown]> = []
  for (const name of ['mf-node-select', 'mf-node-navigate', 'mf-node-copy', 'mf-forest-hover', 'mf-forest-select', 'chain-selected']) {
    el.addEventListener(name, e => seen.push([name, (e as CustomEvent).detail]))
  }
  return seen
}

describe.each(drivers)('Contract-Is-Unchanged: %s', (_name, make) => {
  let g: Driver | null = null

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    lastArgs = {}
    calls = {}
    fed = { nodes: [], links: [] }
  })

  afterEach(() => {
    g?.remove()
    g = null
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  describe('properties', () => {
    it('graphData: every word and line given is shown', async () => {
      g = await make({ graphData: thesaurus() })
      expect(g.shown()).toEqual(['escapement', 'patience', 'sim:calm', 'syn:forbearance', 'syn:tolerance'])
      expect(g.linksShown()).toEqual(['patience>escapement', 'patience>sim:calm', 'patience>syn:forbearance', 'patience>syn:tolerance'])
    })

    it('hiddenRarities: words of a hidden rarity go, with their lines; the central word stays; a missing rarity counts as unusual', async () => {
      g = await make({ graphData: thesaurus() })
      await g.set({ hiddenRarities: new Set<Rarity>(['rare', 'unusual']) })
      expect(g.shown()).toEqual(['patience', 'syn:tolerance'])
      expect(g.linksShown()).toEqual(['patience>syn:tolerance'])
    })

    it('hiddenRelations: a word only a hidden relation reaches goes, and so does every line of that relation', async () => {
      g = await make({ graphData: thesaurus() })
      await g.set({ hiddenRelations: new Set<RelationType>(['similar']) })
      expect(g.shown()).toEqual(['patience', 'syn:forbearance', 'syn:tolerance'])
      expect(g.linksShown()).toEqual(['patience>syn:forbearance', 'patience>syn:tolerance'])
    })

    it('forest and forestVisible: forest words skip the filters while shown; hiding the forest hides its words and lines', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay, hiddenRarities: new Set<Rarity>(['rare']) })
      const forestOnly = c.data.nodes.filter(n => n.relationType === 'metaphor').map(n => n.id)
      expect(forestOnly.length).toBeGreaterThan(3)
      expect(g.shown()).toEqual(expect.arrayContaining([...forestOnly, 'escapement']))
      expect(g.shown()).not.toContain('syn:forbearance')
      expect(g.linksShown().length).toBeGreaterThan(forestOnly.length)
      const withLines = g.linksShown()
      await g.set({ forestVisible: false })
      expect(g.shown()).toEqual(['patience', 'sim:calm', 'syn:tolerance'])
      expect(g.linksShown()).toEqual(['patience>sim:calm', 'patience>syn:tolerance'])
      await g.set({ forestVisible: true })
      expect(g.linksShown()).toEqual(withLines)
    })

    it('forestLit: the words on a lit path are lit, and no others; nothing is lit without it', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay })
      expect(g.lit()).toEqual([])
      await g.set({ forestLit: new Set([pathKey(endpoint('varve'))]) })
      const lit = g.lit()
      expect(lit).toContain('varve')
      expect(lit).not.toContain('keloid')
      expect(lit).not.toContain('patience')
      await g.set({ forestLit: null })
      expect(g.lit()).toEqual([])
    })

    it('forestSelectedId: the word with that forest id carries the selection, and only while the forest is shown', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay })
      await g.set({ forestSelectedId: 'keloid' })
      expect(g.selected()).toEqual(['keloid'])
      await g.set({ forestVisible: false })
      expect(g.selected()).toEqual([])
    })

    it('holdOnArrival and loading: settled words hold still while a newcomer arrives, and go free when loading ends', async () => {
      g = await make({ graphData: thesaurus(), holdOnArrival: true, loading: true })
      const next = thesaurus()
      next.nodes.push({ id: 'syn:endurance', word: 'endurance', relationType: 'synonym', val: 4, order: 1, rarity: 'common' })
      next.links.push({ source: 'patience', target: 'syn:endurance', relationType: 'synonym', order: 1 })
      // The same objects, as mf-app keeps them across an expansion.
      const kept = new Map(g.el.graphData.nodes.map(n => [n.id, n]))
      next.nodes = next.nodes.map(n => kept.get(n.id) ?? n)
      await g.set({ graphData: next })
      expect(g.held()).toBe(5)
      await g.set({ loading: false })
      expect(g.held()).toBe(0)
    })

    it('holdOnArrival changed after mount: turned on, the next arrival holds; turned off, the one after holds nothing', async () => {
      g = await make({ graphData: thesaurus(), loading: true })
      const grow = (id: string) => {
        const next = { nodes: [...g!.el.graphData.nodes], links: [...g!.el.graphData.links] }
        next.nodes.push({ id: `syn:${id}`, word: id, relationType: 'synonym', val: 4, order: 1, rarity: 'common' })
        next.links.push({ source: 'patience', target: `syn:${id}`, relationType: 'synonym', order: 1 })
        return next
      }
      await g.set({ holdOnArrival: true })
      await g.set({ graphData: grow('endurance') })
      expect(g.held()).toBe(5)
      await g.set({ loading: false })
      expect(g.held()).toBe(0)
      await g.set({ holdOnArrival: false, loading: true })
      await g.set({ graphData: grow('fortitude') })
      expect(g.held()).toBe(0)
    })

    it('labelSize: taken without harm; the words are shown and answer clicks as before', async () => {
      g = await make({ graphData: thesaurus() })
      await g.set({ labelSize: { mode: 'constant', basePx: 22, minPx: 16 } })
      expect(g.shown()).toEqual(['escapement', 'patience', 'sim:calm', 'syn:forbearance', 'syn:tolerance'])
      const seen = listen(g.el)
      g.click('sim:calm')
      expect(seen.map(([name]) => name)).toEqual(['mf-node-select'])
      expect(seen[0][1]).toBe(byId(g.el, 'sim:calm'))
    })

    it('holdOnArrival off: nothing is held when a newcomer arrives', async () => {
      g = await make({ graphData: thesaurus() })
      const next = { ...thesaurus(), nodes: [...g.el.graphData.nodes, { id: 'syn:endurance', word: 'endurance', relationType: 'synonym' as const, val: 4, order: 1 as const }] }
      await g.set({ graphData: next })
      expect(g.held()).toBe(0)
    })

    it('forest and viewportWidth: a new forest is framed, with more room kept on a wide screen than a narrow one', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay, viewportWidth: 1200 })
      g.disturb()
      expect(g.framedPadding()).toBeNull()
      await g.wait(3300)
      expect(g.framedPadding()).toBe(110)
      g.remove()
      lastArgs = {}
      const d = withForest()
      g = await make({ graphData: d.data, forest: d.overlay, viewportWidth: 600 })
      g.disturb()
      await g.wait(3300)
      expect(g.framedPadding()).toBe(30)
    })

    it('forestLit: lighting a path does not frame the camera again', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay })
      await g.wait(3300)
      g.disturb()
      await g.set({ forestLit: new Set([pathKey(endpoint('varve'))]) })
      await g.wait(3300)
      expect(g.framedPadding()).toBeNull()
    })
  })

  describe('focusNode', () => {
    it('centres the camera on a word the graph holds and answers true', async () => {
      g = await make({ graphData: thesaurus() })
      expect(g.el.focusNode('syn:tolerance')).toBe(true)
      expect(g.centredOn()).toBe('syn:tolerance')
    })

    it('called before the graph is ready, answers true for a held word and centres on it once ready', async () => {
      g = await make({ graphData: thesaurus() }, { loading: true })
      expect(g.el.focusNode('syn:tolerance')).toBe(true)
      expect(g.el.focusNode('nowhere')).toBe(false)
      await g.finishLoading()
      expect(g.centredOn()).toBe('syn:tolerance')
    })

    it('answers false for a word the graph does not hold, and leaves the camera be', async () => {
      g = await make({ graphData: thesaurus() })
      g.el.focusNode('sim:calm')
      expect(g.centredOn()).toBe('sim:calm')
      expect(g.el.focusNode('nowhere')).toBe(false)
      // A word is not an id: focusNode takes ids only.
      expect(g.el.focusNode('calm')).toBe(false)
      expect(g.centredOn()).toBe('sim:calm')
    })
  })

  describe('events', () => {
    it('mf-node-select: a click opens a thesaurus word, with the word itself as the detail, once the double-click wait is over', async () => {
      g = await make({ graphData: thesaurus() })
      const seen = listen(g.el)
      g.click('syn:tolerance')
      expect(seen.map(([name]) => name)).toEqual(['mf-node-select'])
      expect(seen[0][1]).toBe(byId(g.el, 'syn:tolerance'))
    })

    it('mf-node-navigate: a double click navigates and sends no select, a forest word too', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay })
      const seen = listen(g.el)
      g.doubleClick('syn:tolerance')
      g.doubleClick('varve')
      expect(seen).toEqual([
        ['mf-node-navigate', byId(g.el, 'syn:tolerance')],
        ['mf-forest-hover', { target: { kind: 'node', id: 'varve' } }],
        ['mf-node-navigate', byId(g.el, 'varve')],
      ])
      // The graph's own node objects, not copies.
      expect(seen[0][1]).toBe(byId(g.el, 'syn:tolerance'))
      expect(seen[2][1]).toBe(byId(g.el, 'varve'))
    })

    it('mf-node-copy: a right click on a word copies it', async () => {
      g = await make({ graphData: thesaurus() })
      const seen = listen(g.el)
      g.rightClick('syn:forbearance')
      // The word, not the id.
      expect(seen).toEqual([['mf-node-copy', { word: 'forbearance' }]])
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('forbearance')
    })

    it('mf-forest-hover: a forest word or line hovers, nothing ends it, and a thesaurus word sends nothing', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay })
      const seen = listen(g.el)
      g.hover('keloid')
      g.hover(null)
      g.hoverLink('lake sediment', 'varve')
      g.hover(null)
      g.hover('syn:tolerance')
      expect(seen).toEqual([
        ['mf-forest-hover', { target: { kind: 'node', id: 'keloid' } }],
        ['mf-forest-hover', { target: null }],
        ['mf-forest-hover', { target: { kind: 'link', source: 'lake sediment', target: 'varve' } }],
        ['mf-forest-hover', { target: null }],
      ])
    })

    it('mf-forest-hover: touch never hovers', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay })
      const seen = listen(g.el)
      g.hover('keloid', 'touch')
      expect(seen.filter(([name]) => name === 'mf-forest-hover')).toEqual([])
    })

    it('mf-forest-select: a forest word selects itself and opens nothing; a forest line selects itself; the background clears', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay })
      const seen = listen(g.el)
      g.click('keloid')
      g.clickLink('lake sediment', 'varve')
      g.clickBackground()
      // A mouse hovers what it is about to click, so each select follows its hover.
      expect(seen).toEqual([
        ['mf-forest-hover', { target: { kind: 'node', id: 'keloid' } }],
        ['mf-forest-select', { target: { kind: 'node', id: 'keloid' } }],
        // Straight from a word to a line: the word's hover ends first.
        ['mf-forest-hover', { target: null }],
        ['mf-forest-hover', { target: { kind: 'link', source: 'lake sediment', target: 'varve' } }],
        ['mf-forest-select', { target: { kind: 'link', source: 'lake sediment', target: 'varve' } }],
        ['mf-forest-hover', { target: null }],
        ['mf-forest-select', { target: null }],
      ])
    })

    it('mf-forest-select: with no forest a background click sends nothing', async () => {
      g = await make({ graphData: thesaurus() })
      const seen = listen(g.el)
      g.clickBackground()
      expect(seen).toEqual([])
    })

    it('chain-selected: never sent while browsing, whatever is clicked', async () => {
      const c = withForest()
      g = await make({ graphData: c.data, forest: c.overlay })
      const seen = listen(g.el)
      g.click('syn:tolerance')
      g.click('keloid')
      g.clickLink('lake sediment', 'varve')
      expect(seen.filter(([name]) => name === 'chain-selected')).toEqual([])
      expect(seen.filter(([name]) => name !== 'mf-forest-hover').length).toBe(3)
    })
  })
})

/** Both drivers really reached their states: guards the suite against passing on two empty renderers. */
describe('Contract-Is-Unchanged: the two drivers see the same non-empty graph', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    lastArgs = {}
    fed = { nodes: [], links: [] }
  })
  afterEach(() => vi.useRealTimers())

  it('shows the same words and lines under both, forest included', async () => {
    const seen: string[][] = []
    for (const [, make] of drivers) {
      const c = withForest()
      const g = await make({ graphData: c.data, forest: c.overlay })
      seen.push([...g.shown(), ...g.linksShown()])
      g.remove()
    }
    expect(seen[0].length).toBeGreaterThan(20)
    expect(seen[1]).toEqual(seen[0])
  })
})
