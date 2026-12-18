import { LABEL_STYLES, labelScaleAt } from './labels'
import { describe, it, expect, vi } from 'vitest'
import { mulberry32 } from '@/lib/random'
import type { GraphLink, GraphNode, Rarity, RelationType } from './types'
import { createCamera, project } from './camera'
import {
  buildFrame, flickerKey, motionRate, motionRun, MIN_MARK_RADIUS, MOTION_EASE_MS, MOTION_QUIET_MS, SPARK_MS,
  type Frame, type FrameFilters, type LayoutView,
} from './frame'
import { FOREST_FADE_MS, type ForestNodeInfo } from './forest'
import { FOREST_COLOURS, NODE_COLOURS } from './colours'
import { ghostAlphas } from './ghost-fade'

const rand = mulberry32(0xf4a3e)
const between = (lo: number, hi: number) => lo + (hi - lo) * rand()
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]

const RARITIES: Rarity[] = ['common', 'unusual', 'rare']
const RELATIONS: RelationType[] = ['synonym', 'hypernym', 'hyponym', 'similar']

/** A random graph: one central word, then words of every rarity and relation, plus a few forest-only words. */
function randomGraph(n: number) {
  const nodes: GraphNode[] = [{ id: 'w0', word: 'w0', relationType: 'central', val: 4, order: 0 }]
  for (let i = 1; i < n; i++) {
    const metaphor = rand() < 0.1
    nodes.push({
      id: `w${i}`, word: `w${i}`, val: between(1, 8), order: 1,
      relationType: metaphor ? 'metaphor' : pick(RELATIONS),
      rarity: rand() < 0.15 ? undefined : pick(RARITIES),
    })
  }
  const links: GraphLink[] = []
  for (let i = 1; i < n; i++) {
    links.push({ source: 'w0', target: `w${i}`, relationType: pick(RELATIONS), order: 1 })
    if (rand() < 0.5) links.push({ source: `w${i}`, target: `w${Math.floor(rand() * n)}`, relationType: pick(RELATIONS), order: 2 })
  }
  return { nodes, links }
}

/** What the layout hands over: a flat x, y, z array, an index lookup and a size. Words named in `missing` have no slot. */
function fakeLayout(nodes: GraphNode[], spread = 300, missing: ReadonlySet<string> = new Set()): LayoutView {
  const placed = nodes.filter(n => !missing.has(n.id))
  const positions = new Float32Array(placed.length * 3).map(() => between(-spread, spread))
  const index = new Map(placed.map((n, i) => [n.id, i]))
  return { positions: () => positions, indexOf: id => index.get(id) ?? -1, size: placed.length }
}

const noFilters: FrameFilters = { hiddenRarities: new Set(), hiddenRelations: new Set(), reach: null }
// Everything in the test cloud lies in front of this camera.
const facingAll = () => createCamera({ x: 0, y: 0, z: 2000, width: 1000, height: 800 })

// The oracle restates the browse rules plainly (no forest), without the code's helpers.
const allowedByFilters = (n: GraphNode, f: FrameFilters) =>
  n.relationType === 'metaphor' ? false
    : n.relationType === 'central' ? true
      : !(f.reach && !f.reach.has(n.id)) && !f.hiddenRarities.has(n.rarity ?? 'unusual')

describe('Frame-Holds-What-Is-Drawn: the frame lists every word the filters allow and no other, each with a screen position', () => {
  const allowed = allowedByFilters

  it('holds exactly the allowed words under many random filters', () => {
    let kept = 0
    let filteredOut = 0
    for (let trial = 0; trial < 100; trial++) {
      const { nodes, links } = randomGraph(60)
      const filters: FrameFilters = {
        hiddenRarities: new Set(RARITIES.filter(() => rand() < 0.4)),
        hiddenRelations: new Set(),
        reach: rand() < 0.5 ? new Set(nodes.filter(() => rand() < 0.7).map(n => n.id)) : null,
      }
      const frame = buildFrame({ nodes, links, layout: fakeLayout(nodes), filters, camera: facingAll(), time: 0 })
      const want = nodes.filter(n => allowed(n, filters)).map(n => n.id).sort()
      expect(frame.nodes.map(n => n.id).sort()).toEqual(want)
      kept += want.length
      filteredOut += nodes.length - want.length
    }
    expect(kept).toBeGreaterThan(1000)
    expect(filteredOut).toBeGreaterThan(1000)
  })

  it('holds a forest word whatever the rarity and reach filters say, and a forest-only word only while the forest is on', () => {
    let bypassed = 0 // forest words the filters alone would have hidden
    let forestOnly = 0
    for (let trial = 0; trial < 100; trial++) {
      const { nodes, links } = randomGraph(60)
      const filters: FrameFilters = {
        hiddenRarities: new Set(RARITIES.filter(() => rand() < 0.5)),
        hiddenRelations: new Set(),
        reach: rand() < 0.5 ? new Set(nodes.filter(() => rand() < 0.5).map(n => n.id)) : null,
      }
      // The forest covers a random third of the words, thesaurus words among them.
      const forest = new Map<string, ForestNodeInfo>(nodes.filter(() => rand() < 0.33)
        .map(n => [n.id, { role: 'hop', forestId: `f-${n.id}`, depth: 1, pathKeys: [], live: false }]))
      const frame = buildFrame({ nodes, links, layout: fakeLayout(nodes), filters, camera: facingAll(), time: 0, forest })
      // The rule restated: forest-only words show with the forest; central and forest words skip the filters.
      const want = nodes.filter(n => n.relationType === 'metaphor' || n.relationType === 'central' || forest.has(n.id) || allowed(n, filters))
        .map(n => n.id).sort()
      expect(frame.nodes.map(n => n.id).sort()).toEqual(want)
      bypassed += nodes.filter(n => forest.has(n.id) && n.relationType !== 'metaphor' && n.relationType !== 'central' && !allowed(n, filters)).length
      forestOnly += nodes.filter(n => n.relationType === 'metaphor').length
    }
    expect(bypassed).toBeGreaterThan(100)
    expect(forestOnly).toBeGreaterThan(100)
  })

  it('gives each word the screen position the camera gives it', () => {
    const { nodes, links } = randomGraph(80)
    const layout = fakeLayout(nodes)
    const camera = facingAll()
    const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera, time: 0 })
    expect(frame.nodes.length).toBeGreaterThan(50)
    const pos = layout.positions()
    for (const d of frame.nodes) {
      const i = layout.indexOf(d.id)
      const p = project(camera, pos[3 * i], pos[3 * i + 1], pos[3 * i + 2], 0.5 * Math.cbrt(nodes.find(n => n.id === d.id)!.val))!
      expect([d.x, d.y, d.depth, d.radius]).toEqual([p.x, p.y, p.depth, Math.max(p.radius, MIN_MARK_RADIUS)])
    }
  })
})

describe('Frame-Holds-What-Is-Drawn: a word behind the viewer or without a position is left out, and the rest run far to near', () => {
  it('leaves out exactly the words behind the near plane, and lists the rest far to near', () => {
    let behind = 0
    let ahead = 0
    for (let trial = 0; trial < 60; trial++) {
      const { nodes, links } = randomGraph(80)
      const layout = fakeLayout(nodes)
      const camera = createCamera({ x: between(-100, 100), y: between(-100, 100), z: between(-100, 100), yaw: between(-6, 6), pitch: between(-1.2, 1.2), width: 800, height: 600 })
      const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera, time: 0 })
      // Independent oracle: the forward axis from yaw and pitch, and a dot product.
      const fwd = [Math.cos(camera.pitch) * Math.sin(camera.yaw), Math.sin(camera.pitch), -Math.cos(camera.pitch) * Math.cos(camera.yaw)]
      const pos = layout.positions()
      const want = nodes.filter(n => {
        if (n.relationType === 'metaphor') return false
        const i = layout.indexOf(n.id)
        const d = (pos[3 * i] - camera.x) * fwd[0] + (pos[3 * i + 1] - camera.y) * fwd[1] + (pos[3 * i + 2] - camera.z) * fwd[2]
        const inFront = d >= camera.near
        if (inFront) ahead++; else behind++
        return inFront
      }).map(n => n.id)
      expect(frame.nodes.map(n => n.id).sort()).toEqual(want.sort())
      for (let k = 1; k < frame.nodes.length; k++) expect(frame.nodes[k - 1].depth).toBeGreaterThanOrEqual(frame.nodes[k].depth)
    }
    expect(ahead).toBeGreaterThan(500)
    expect(behind).toBeGreaterThan(500)
  })

  it('leaves out a word the layout has no position for', () => {
    const { nodes, links } = randomGraph(30)
    const missing = new Set(['w3', 'w7'])
    const frame = buildFrame({ nodes, links, layout: fakeLayout(nodes, 300, missing), filters: noFilters, camera: facingAll(), time: 0 })
    const ids = new Set(frame.nodes.map(n => n.id))
    expect(ids.size).toBeGreaterThan(15)
    for (const id of missing) expect(ids.has(id)).toBe(false)
  })
})

describe('Frame-Holds-What-Is-Drawn: a line is listed when its relation is shown, both of its words are allowed and at least one end is in front of the viewer', () => {
  const metaphorInfo = { grounds: ['g'], pathKeys: [], forestSource: 'a', forestTarget: 'b' }
  const end = (e: unknown) => (typeof e === 'string' ? e : (e as GraphNode).id)

  it('lists each such line once, indexed to its drawn words, with -1 for an end that is not drawn', () => {
    let both = 0
    let oneEnd = 0
    let dropped = 0
    for (let trial = 0; trial < 60; trial++) {
      const { nodes, links } = randomGraph(50)
      // Extra shapes the browse graph really holds: forest links, a link to a word that is not there,
      // and ends the library has already replaced by node objects.
      links.push({ source: 'w1', target: 'w2', relationType: 'metaphor', order: 1, metaphor: metaphorInfo })
      links.push({ source: 'w1', target: 'nowhere', relationType: 'synonym', order: 1 })
      links.push({ source: nodes[3] as unknown as string, target: nodes[4] as unknown as string, relationType: 'synonym', order: 1 })
      const filters: FrameFilters = {
        hiddenRarities: new Set(RARITIES.filter(() => rand() < 0.3)),
        hiddenRelations: new Set(RELATIONS.filter(() => rand() < 0.3)),
        reach: null,
      }
      const camera = createCamera({ x: between(-50, 50), z: between(-50, 50), yaw: between(-6, 6), width: 800, height: 600 })
      const layout = fakeLayout(nodes)
      const frame = buildFrame({ nodes, links, layout, filters, camera, time: 0 })
      const drawn = new Set(frame.nodes.map(n => n.id))
      const allowedIds = new Set(nodes.filter(n => allowedByFilters(n, filters)).map(n => n.id))
      const front = (id: string) => drawn.has(id)
      const name = (id: string) => (front(id) ? id : '-')
      const want = links
        .filter(l => !l.metaphor && !filters.hiddenRelations.has(l.relationType)
          && allowedIds.has(end(l.source)) && allowedIds.has(end(l.target))
          && (front(end(l.source)) || front(end(l.target))))
        .map(l => `${name(end(l.source))}>${name(end(l.target))}`)
        .sort()
      const got = frame.edges.map(e => `${e.a < 0 ? '-' : frame.nodes[e.a].id}>${e.b < 0 ? '-' : frame.nodes[e.b].id}`).sort()
      expect(got).toEqual(want)
      for (const e of frame.edges) {
        expect(e.a >= 0 || e.b >= 0).toBe(true)
        if (e.a >= 0 && e.b >= 0) both++
        else oneEnd++
      }
      dropped += links.length - want.length
    }
    expect(both).toBeGreaterThan(200)
    expect(oneEnd).toBeGreaterThan(100)
    expect(dropped).toBeGreaterThan(300)
  })
})

// A forest laid over a thesaurus graph: a source, hops and endpoints that carry paths, and plain words.

const PATHS = ['p0', 'p1', 'p2', 'p3']

function forestScene() {
  const nodes: GraphNode[] = [{ id: 'src', word: 'src', relationType: 'central', val: 4, order: 0 }]
  const info = new Map<string, ForestNodeInfo>([['src', { role: 'source', forestId: 'f-src', depth: 0, pathKeys: [], live: false }]])
  const links: GraphLink[] = []
  const pathKeysOf = new Map<string, string[]>()
  for (let i = 0; i < 24; i++) {
    const id = `m${i}`
    const role = i % 3 === 0 ? 'endpoint' : 'hop'
    const pathKeys = PATHS.filter(() => rand() < 0.4)
    pathKeysOf.set(id, pathKeys)
    nodes.push({ id, word: id, relationType: 'metaphor', val: 3, order: 1 })
    info.set(id, { role, forestId: `f-${id}`, depth: 1, pathKeys, live: role === 'endpoint' && i % 2 === 0 })
    links.push({
      source: i < 3 ? 'src' : `m${i - 3}`, target: id, relationType: 'metaphor', order: 1,
      metaphor: { grounds: [`g${i}`], pathKeys, forestSource: 'a', forestTarget: id },
    })
  }
  for (let i = 0; i < 10; i++) {
    nodes.push({ id: `t${i}`, word: `t${i}`, relationType: 'synonym', val: 1, order: 1, rarity: 'common' })
    links.push({ source: 'src', target: `t${i}`, relationType: 'synonym', order: 1 })
  }
  return { nodes, links, info, pathKeysOf }
}

describe('Frame-Holds-What-Is-Drawn: a lit path lights its marks and dims every mark off it', () => {
  it('lights exactly the words and lines whose paths are lit, and dims the rest', () => {
    const scene = forestScene()
    const layout = fakeLayout(scene.nodes)
    let lit = 0
    let dimmed = 0
    let plain = 0
    for (let trial = 0; trial < 40; trial++) {
      const litSet = new Set(PATHS.filter(() => rand() < 0.5))
      const frame = buildFrame({
        nodes: scene.nodes, links: scene.links, layout, filters: noFilters, camera: facingAll(), time: 0,
        forest: scene.info, lit: litSet,
      })
      const byId = new Map(frame.nodes.map(n => [n.id, n]))
      // Every forest word is present: reaching this check is the premise of the rest.
      expect(frame.nodes.filter(n => n.kind.startsWith('forest-')).length).toBe(25)
      for (const [id, keys] of scene.pathKeysOf) {
        const n = byId.get(id)!
        const onLit = keys.some(k => litSet.has(k))
        const state = litSet.size === 0 ? 'normal' : onLit ? 'lit' : 'dim'
        expect(n.lit).toBe(state === 'lit')
        expect(n.opacity).toBeCloseTo(state === 'dim' ? 0.22 * 0.9 : 0.9, 6)
        if (state === 'lit') lit++
        if (state === 'dim') dimmed++
      }
      // Thesaurus words recede while a forest is shown, further while a path is lit.
      for (const n of frame.nodes.filter(n => n.id.startsWith('t'))) {
        expect(n.opacity).toBeCloseTo((litSet.size > 0 ? 0.18 : 0.55) * 0.9, 6)
        expect(n.lit).toBe(false)
        plain++
      }
      const metaphorEdges = frame.edges.filter(e => frame.nodes[e.b].id.startsWith('m'))
      expect(metaphorEdges.length).toBe(24)
      for (const e of metaphorEdges) {
        const keys = scene.pathKeysOf.get(frame.nodes[e.b].id)!
        const state = litSet.size === 0 ? 'normal' : keys.some(k => litSet.has(k)) ? 'lit' : 'dim'
        expect(e.lit).toBe(state === 'lit')
        expect(e.width).toBe(state === 'lit' ? 2.4 : 1.1)
        expect(e.colour).toBe(state === 'lit' ? FOREST_COLOURS.spark : FOREST_COLOURS.branch)
        expect(e.opacity).toBeCloseTo((state === 'lit' ? 1 : state === 'dim' ? 0.16 : 0.85) * 0.6, 6)
      }
    }
    expect(lit).toBeGreaterThan(50)
    expect(dimmed).toBeGreaterThan(50)
    expect(plain).toBeGreaterThan(100)
  })

  it('keeps the source word gold and full at every emphasis, and shows no forest word when the forest is off', () => {
    const scene = forestScene()
    const layout = fakeLayout(scene.nodes)
    const withForest = buildFrame({ nodes: scene.nodes, links: scene.links, layout, filters: noFilters, camera: facingAll(), time: 0, forest: scene.info, lit: new Set(['p0']) })
    const src = withForest.nodes.find(n => n.id === 'src')!
    expect([src.colour, src.opacity, src.kind]).toEqual([NODE_COLOURS.central, 0.9, 'forest-source'])
    const without = buildFrame({ nodes: scene.nodes, links: scene.links, layout, filters: noFilters, camera: facingAll(), time: 0 })
    expect(without.nodes.some(n => n.id.startsWith('m'))).toBe(false)
    expect(without.nodes.length).toBe(11)
    expect(without.edges.every(e => !without.nodes[e.b].id.startsWith('m'))).toBe(true)
    // Off the forest, thesaurus words are not receded.
    expect(without.nodes.find(n => n.id === 't0')!.opacity).toBeCloseTo(0.9, 6)
  })
})


describe('Frame-Holds-What-Is-Drawn: a ghost draws as faint as its fade says, and its line takes the nearer end', () => {
  it('fades a ghost and its line by the levels in the fade map', () => {
    const nodes: GraphNode[] = [
      { id: 'c', word: 'c', relationType: 'central', val: 4, order: 0 },
      { id: 'g', word: 'g', relationType: 'synonym', val: 1, order: 1, ghost: true, rarity: 'rare' },
      { id: 's', word: 's', relationType: 'synonym', val: 1, order: 1, rarity: 'rare' },
    ]
    const links: GraphLink[] = [
      { source: 'c', target: 'g', relationType: 'synonym', order: 1, ghost: true },
      { source: 'c', target: 's', relationType: 'synonym', order: 1 },
    ]
    const layout = fakeLayout(nodes)
    for (const fade of [0, 0.25, 0.5, 0.75, 1]) {
      const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera: facingAll(), time: 0, ghostFades: new Map([['g', fade]]) })
      const g = frame.nodes.find(n => n.id === 'g')!
      const solid = frame.nodes.find(n => n.id === 's')!
      expect(g.ghost).toBe(true)
      expect(g.opacity).toBeCloseTo(ghostAlphas(fade).node * 0.9, 6)
      expect(g.labelOpacity).toBeCloseTo(ghostAlphas(fade).label, 2)
      expect([solid.ghost, solid.opacity, solid.labelOpacity]).toEqual([false, 0.9, 1])
      const ghostEdge = frame.edges.find(e => frame.nodes[e.b].id === 'g')!
      const solidEdge = frame.edges.find(e => frame.nodes[e.b].id === 's')!
      expect(ghostEdge.opacity).toBeCloseTo(ghostAlphas(fade).edge * 0.6, 6)
      expect(ghostEdge.width).toBe(0.3)
      expect([solidEdge.opacity, solidEdge.width]).toEqual([0.15 * 0.6, 1])
    }
  })
})

describe('Frame-Holds-What-Is-Drawn: an unjudged link flickers until judged and a dropped mark fades out', () => {
  const nodes: GraphNode[] = [
    { id: 'src', word: 'src', relationType: 'central', val: 4, order: 0 },
    { id: 'a', word: 'a', relationType: 'metaphor', val: 1, order: 1 },
    { id: 'b', word: 'b', relationType: 'metaphor', val: 1, order: 1 },
    { id: 'c', word: 'c', relationType: 'metaphor', val: 1, order: 1 },
  ]
  const mark = (target: string, stream?: 'pending' | 'kept' | 'fading', fadeUntil?: number): GraphLink => ({
    source: 'src', target, relationType: 'metaphor', order: 1,
    metaphor: { grounds: ['edge', 'pull'], pathKeys: [], forestSource: 'src', forestTarget: target, stream, fadeUntil },
  })
  const info = (stream?: 'pending' | 'kept' | 'fading', fadeUntil?: number): ForestNodeInfo =>
    ({ role: 'endpoint', forestId: 'f', depth: 1, pathKeys: [], live: true, stream, fadeUntil })
  const forest = new Map<string, ForestNodeInfo>([
    ['src', { role: 'source', forestId: 's', depth: 0, pathKeys: [], live: false }],
    ['a', info('pending')], ['b', info('kept')], ['c', info('fading', 400)],
  ])
  const links = [mark('a', 'pending'), mark('b', 'kept'), mark('c', 'fading', 400)]
  const layout = fakeLayout(nodes)
  const build = (extra: Partial<Parameters<typeof buildFrame>[0]>) =>
    buildFrame({ nodes, links, layout, filters: noFilters, camera: facingAll(), time: 0, forest, ...extra })
  const edgeTo = (f: ReturnType<typeof build>, id: string) => f.edges.find(e => f.nodes[e.b].id === id)!

  it('gives only the unjudged link a brightness, the one the flicker map holds', () => {
    for (const level of [0.08, 0.5, 1]) {
      const f = build({ flicker: new Map([[flickerKey(links[0]), level]]) })
      expect(edgeTo(f, 'a').flicker).toBe(level)
      expect(edgeTo(f, 'b').flicker).toBeUndefined()
      expect(edgeTo(f, 'c').flicker).toBeUndefined()
      expect(f.nodes.find(n => n.id === 'a')!.pending).toBe(true)
    }
    expect(edgeTo(build({}), 'a').flicker).toBe(1) // no brightness yet: full
  })

  it('measures a spark\'s speed per millisecond: the library moves it once per 60 Hz render frame', () => {
    expect(edgeTo(build({}), 'b').particleSpeed).toBeCloseTo(0.0045 * 60 / 1000, 9)
  })

  it('holds an unjudged link still and dotted when motion is reduced', () => {
    const f = build({ reducedMotion: true })
    const e = edgeTo(f, 'a')
    expect([e.flicker, e.particles, e.particleSpeed]).toEqual([undefined, 6, 0])
    expect(e.arrow).toBeGreaterThan(0)
    expect(edgeTo(f, 'b').particles).toBe(0)
    expect(edgeTo(build({}), 'b').particles).toBe(2)
    expect(edgeTo(build({}), 'b').arrow).toBe(0)
  })

  it('fades a dropped mark and its line from full to nothing over the fade time', () => {
    let lastNode = Infinity
    let lastEdge = Infinity
    for (const time of [400 - FOREST_FADE_MS, 400 - FOREST_FADE_MS * 0.75, 400 - FOREST_FADE_MS / 2, 400 - FOREST_FADE_MS / 4, 400, 500]) {
      const f = build({ time })
      const n = f.nodes.find(x => x.id === 'c')!
      expect(n.fading).toBe(true)
      expect(n.opacity).toBeLessThanOrEqual(lastNode)
      expect(edgeTo(f, 'c').opacity).toBeLessThanOrEqual(lastEdge)
      lastNode = n.opacity
      lastEdge = edgeTo(f, 'c').opacity
    }
    expect([lastNode, lastEdge]).toEqual([0, 0])
    expect(build({ time: 400 - FOREST_FADE_MS }).nodes.find(x => x.id === 'c')!.opacity).toBeCloseTo(0.9, 6)
  })

  it('sits an unjudged label at 0.75 and fades a dropped one with its mark, over any dimming', () => {
    const lit = new Set(['x']) // none of the three is on a lit path, so each would otherwise dim
    const label = (time: number, id: string) => build({ lit, time }).nodes.find(n => n.id === id)!.labelOpacity
    expect(label(0, 'b')).toBe(0.49) // kept: dims to the faintest its endpoint white reads at 4.5:1 on its halo and the stage
    expect(label(0, 'a')).toBe(0.75) // unjudged: overrides dim, as the stylesheet does
    expect(build({}).nodes.find(n => n.id === 'a')!.labelOpacity).toBe(0.75)
    const seen = [400 - FOREST_FADE_MS, 400 - FOREST_FADE_MS / 2, 400 - FOREST_FADE_MS / 4, 400].map(t => label(t, 'c'))
    expect(seen).toEqual([1, 0.5, 0.25, 0])
  })

  it('carries the live star, the selection and the grounds written along a line', () => {
    const f = build({ selectedForestId: 'f' })
    const a = f.nodes.find(n => n.id === 'a')!
    expect([a.mark, a.selected]).toEqual(['✦', true])
    expect(f.nodes.find(n => n.id === 'src')!.selected).toBe(false)
    expect(build({}).nodes.some(n => n.selected)).toBe(false)
    expect(edgeTo(f, 'b').label).toEqual(['edge', 'pull'])
  })
})

describe('Frame-Holds-What-Is-Drawn: the glow method is the one asked for, and full by default', () => {
  it('passes the glow method and the time through', () => {
    const { nodes, links } = randomGraph(5)
    const base = { nodes, links, layout: fakeLayout(nodes), filters: noFilters, camera: facingAll(), time: 1234 }
    expect(buildFrame(base).glow).toBe('full')
    for (const glow of ['full', 'sprite', 'off'] as const) expect(buildFrame({ ...base, glow }).glow).toBe(glow)
    expect(buildFrame(base).time).toBe(1234)
  })
})

describe('Frame-Holds-What-Is-Drawn: building a frame changes nothing it was given', () => {
  it('gives equal frames for equal input and leaves the graph and positions as they were', () => {
    const { nodes, links } = randomGraph(60)
    const layout = fakeLayout(nodes)
    const before = JSON.stringify([nodes, links, Array.from(layout.positions())])
    const camera = createCamera({ z: 400, width: 500, height: 500 })
    const input = { nodes, links, layout, filters: noFilters, camera, time: 5 }
    const one = buildFrame(input)
    const two = buildFrame(input)
    expect(one.nodes.length).toBeGreaterThan(30)
    expect(one.edges.length).toBeGreaterThan(30)
    expect(two).toEqual(one)
    expect(JSON.stringify([nodes, links, Array.from(layout.positions())])).toBe(before)
  })
})

describe('Frame-Holds-What-Is-Drawn: flying past a word keeps its lines, cut at the near plane', () => {
  it('keeps every spoke of a word behind the camera, with its behind end on the near plane', () => {
    const centre: GraphNode = { id: 'c', word: 'c', relationType: 'central', val: 4, order: 0 }
    const rim: GraphNode[] = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, word: `r${i}`, relationType: 'synonym', val: 1, order: 1, rarity: 'common' }))
    const nodes = [centre, ...rim]
    const links: GraphLink[] = rim.map(r => ({ source: 'c', target: r.id, relationType: 'synonym', order: 1 }))
    // The centre sits at the origin; the rim lies ahead of a camera that has flown past it.
    const positions = new Float32Array(3 * nodes.length)
    rim.forEach((_, i) => positions.set([between(-150, 150), between(-100, 100), between(-300, -100)], 3 * (i + 1)))
    const layout: LayoutView = { positions: () => positions, indexOf: id => nodes.findIndex(n => n.id === id), size: nodes.length }
    const camera = createCamera({ x: 0, y: 0, z: -60, near: 2, width: 800, height: 600 })

    const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera, time: 0 })
    expect(frame.nodes.some(n => n.id === 'c')).toBe(false) // the word itself is behind, so not drawn
    expect(frame.nodes.length).toBe(40)
    expect(frame.edges.length).toBe(40) // but all its spokes stay
    const loose = { ...camera, near: camera.near - 1e-6 }
    for (const e of frame.edges) {
      expect(e.a).toBe(-1)
      const b = frame.nodes[e.b]
      const i = layout.indexOf(b.id)
      // The centre is 60 behind the camera's plane, the rim word is d ahead; the near plane is 2 ahead.
      const d = -positions[3 * i + 2] - 60 // rim depth below the camera
      const t = (60 + camera.near) / (60 + d)
      const cut = { x: t * positions[3 * i], y: t * positions[3 * i + 1], z: t * positions[3 * i + 2] }
      const p = project(loose, cut.x, cut.y, cut.z, 1)!
      expect(p.depth).toBeCloseTo(camera.near, 4)
      expect(e.x1).toBeCloseTo(p.x, 3)
      expect(e.y1).toBeCloseTo(p.y, 3)
      expect(e.x2).toBe(b.x)
      expect(e.y2).toBe(b.y)
    }
  })

  it('draws a line between two drawn words from one word to the other, and none with both ends behind', () => {
    const nodes: GraphNode[] = ['p', 'q', 'r', 's'].map(id => ({ id, word: id, relationType: 'synonym', val: 1, order: 1, rarity: 'common' }))
    const links: GraphLink[] = [
      { source: 'p', target: 'q', relationType: 'synonym', order: 1 },
      { source: 'r', target: 's', relationType: 'synonym', order: 1 },
    ]
    const positions = Float32Array.from([10, 0, -100, -10, 5, -150, 0, 0, 100, 5, 5, 120])
    const layout: LayoutView = { positions: () => positions, indexOf: id => nodes.findIndex(n => n.id === id), size: 4 }
    const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera: createCamera({ z: 0 }), time: 0 })
    expect(frame.edges.length).toBe(1) // r to s is wholly behind
    const e = frame.edges[0]
    const [a, b] = [frame.nodes[e.a], frame.nodes[e.b]]
    expect([a.id, b.id]).toEqual(['p', 'q'])
    expect([e.x1, e.y1, e.x2, e.y2]).toEqual([a.x, a.y, b.x, b.y])
  })
})

describe('Frame-Holds-What-Is-Drawn: each look copied from the old accessors keeps its value', () => {
  const word = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, word: id, relationType: 'metaphor', val: 3, order: 1, ...extra })
  const nodes: GraphNode[] = [
    word('src', { relationType: 'central', val: 8 }),
    word('ep'), word('epCold'), word('hop'), word('hopLive'), word('pend'),
    word('thes', { relationType: 'synonym', rarity: 'common', val: 27 }),
    word('gA', { relationType: 'synonym', rarity: 'rare', ghost: true }),
    word('gB', { relationType: 'synonym', rarity: 'rare', ghost: true }),
  ]
  const info = (role: 'source' | 'endpoint' | 'hop', forestId: string, extra: Partial<ForestNodeInfo> = {}): ForestNodeInfo =>
    ({ role, forestId, depth: 1, pathKeys: [], live: false, ...extra })
  const forest = new Map<string, ForestNodeInfo>([
    ['src', info('source', 'f-src')],
    ['ep', info('endpoint', 'f-ep', { live: true })],
    ['epCold', info('endpoint', 'f-cold', { live: false })],
    ['hop', info('hop', 'f-hop')],
    ['hopLive', info('hop', 'f-hopLive', { live: true })],
    ['pend', info('endpoint', 'f-pend', { stream: 'pending' })],
  ])
  const links: GraphLink[] = [
    { source: 'src', target: 'thes', relationType: 'synonym', order: 1 },
    { source: 'src', target: 'gA', relationType: 'synonym', order: 1, ghost: true },
    { source: 'gB', target: 'thes', relationType: 'synonym', order: 1, ghost: true },
  ]
  // Every word straight ahead at the same depth, so size differences are the size rule alone.
  const DEPTH = 100
  const camera = createCamera({ x: 0, y: 0, z: 0, width: 800, height: 600 })
  const positions = Float32Array.from(nodes.flatMap((_, i) => [i * 4 - 16, 0, -DEPTH]))
  const layout: LayoutView = { positions: () => positions, indexOf: id => nodes.findIndex(n => n.id === id), size: nodes.length }
  const focal = 600 / 2 / Math.tan((camera.fov * Math.PI) / 360)
  const build = (extra: Partial<Parameters<typeof buildFrame>[0]> = {}) =>
    buildFrame({ nodes, links, layout, filters: noFilters, camera, time: 0, ...extra })
  const node = (f: ReturnType<typeof build>, id: string) => f.nodes.find(n => n.id === id)!
  const edge = (f: ReturnType<typeof build>, from: string, to: string) =>
    f.edges.find(e => [e.a, e.b].map(k => f.nodes[k].id).join('>') === `${from}>${to}`)!
  const radiusFor = (val: number) => 0.5 * Math.cbrt(val) * focal / DEPTH

  // The literals below are read off the component, not off frame.ts.
  const cases: Array<[string, () => unknown, unknown]> = [
    ['thesaurus line under a forest: 0.05 of 0.6', () => edge(build({ forest }), 'src', 'thes').opacity, 0.05 * 0.6],
    ['thesaurus ghost line under a forest: 0.03 of 0.6', () => edge(build({ forest }), 'src', 'gA').opacity, 0.03 * 0.6],
    ['thesaurus line while a path is lit: 0.03 of 0.6', () => edge(build({ forest, lit: new Set(['x']) }), 'src', 'thes').opacity, 0.03 * 0.6],
    ['thesaurus line colour under a forest is the pale edge colour', () => edge(build({ forest }), 'src', 'thes').colour, '#e8e0d4'],
    ['endpoint size: value 18', () => node(build({ forest }), 'ep').radius, radiusFor(18)],
    ['hop size: value 1.5', () => node(build({ forest }), 'hop').radius, radiusFor(1.5)],
    ['source keeps its own value', () => node(build({ forest }), 'src').radius, radiusFor(8)],
    ['a thesaurus word keeps its own value under a forest', () => node(build({ forest }), 'thes').radius, radiusFor(27)],
    ['an unjudged mark draws at 0.7 of 0.9', () => node(build({ forest }), 'pend').opacity, 0.7 * 0.9],
    ['a hop is teal', () => node(build({ forest }), 'hop').colour, '#3e9db3'],
    ['an endpoint is white-hot', () => node(build({ forest }), 'ep').colour, '#dff9ff'],
    ['the source stays gold', () => node(build({ forest }), 'src').colour, '#d4af37'],
    ['a live endpoint carries the star', () => node(build({ forest }), 'ep').mark, '✦'],
    ['a cold endpoint carries none', () => node(build({ forest }), 'epCold').mark, undefined],
    ['a live hop carries none', () => node(build({ forest }), 'hopLive').mark, undefined],
    ['the source carries none', () => node(build({ forest }), 'src').mark, undefined],
    ['a ghost line fades from its source end (0.8 -> 0.04 + 0.11 * 0.8)', () => edge(build({ ghostFades: new Map([['gB', 0.8]]) }), 'gB', 'thes').opacity, (0.04 + 0.11 * 0.8) * 0.6],
    ['a ghost line fades from its target end (0.5 -> 0.04 + 0.11 * 0.5)', () => edge(build({ ghostFades: new Map([['gA', 0.5]]) }), 'src', 'gA').opacity, (0.04 + 0.11 * 0.5) * 0.6],
    ['a ghost line with no fade yet is at its faintest', () => edge(build(), 'gB', 'thes').opacity, 0.04 * 0.6],
    ['the selected forest id lights only its own word', () => build({ forest, selectedForestId: 'f-hop' }).nodes.filter(n => n.selected).map(n => n.id), ['hop']],
    ['a second forest id selects the other word', () => build({ forest, selectedForestId: 'f-cold' }).nodes.filter(n => n.selected).map(n => n.id), ['epCold']],
    ['no selected id selects nothing', () => build({ forest, selectedForestId: null }).nodes.filter(n => n.selected).map(n => n.id), []],
    ['an id that is a graph id but not a forest id selects nothing', () => build({ forest, selectedForestId: 'hop' }).nodes.filter(n => n.selected).map(n => n.id), []],
  ]

  it.each(cases)('%s', (_name, actual, want) => {
    if (typeof want === 'number') expect(actual() as number).toBeCloseTo(want, 6)
    else expect(actual()).toEqual(want)
  })
})

describe('Frame-Holds-What-Is-Drawn: a frame does its naming work once, not on every build', () => {
  it('names an unjudged link once however many frames are built', () => {
    const nodes: GraphNode[] = [
      { id: 'src', word: 'src', relationType: 'central', val: 4, order: 0 },
      ...['a', 'b', 'c'].map((id): GraphNode => ({ id, word: id, relationType: 'metaphor', val: 1, order: 1 })),
    ]
    const links: GraphLink[] = ['a', 'b', 'c'].map(t => ({
      source: 'src', target: t, relationType: 'metaphor', order: 1,
      metaphor: { grounds: [], pathKeys: [], forestSource: 'src', forestTarget: t, stream: 'pending' },
    }))
    const forest = new Map<string, ForestNodeInfo>([
      ['src', { role: 'source', forestId: 's', depth: 0, pathKeys: [], live: false }],
      ...['a', 'b', 'c'].map((id): [string, ForestNodeInfo] => [id, { role: 'hop', forestId: id, depth: 1, pathKeys: [], live: false, stream: 'pending' }]),
    ])
    const input = { nodes, links, layout: fakeLayout(nodes), filters: noFilters, camera: facingAll(), time: 0, forest, flicker: new Map<string, number>() }
    const first = buildFrame(input)
    expect(first.edges.filter(e => e.flicker !== undefined).length).toBe(3) // premise: three unjudged lines
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      for (let i = 0; i < 5; i++) buildFrame(input)
      expect(stringify).not.toHaveBeenCalled()
    } finally {
      stringify.mockRestore()
    }
  })
})

describe('Frame-Holds-What-Is-Drawn: a word with no real position brings no line and no NaN into the frame', () => {
  it('leaves out the lines of a word placed at NaN or infinity, and every number in the frame is finite', () => {
    const nodes: GraphNode[] = ['hub', 'ok', 'nan', 'inf', 'ninf'].map(id => ({ id, word: id, relationType: 'synonym', val: 1, order: 1, rarity: 'common' }))
    const links: GraphLink[] = ['ok', 'nan', 'inf', 'ninf'].map(t => ({ source: 'hub', target: t, relationType: 'synonym', order: 1 }))
    const positions = Float32Array.from([0, 0, -100, 20, 0, -100, NaN, 0, -100, 0, Infinity, -100, 0, 0, -Infinity])
    const layout: LayoutView = { positions: () => positions, indexOf: id => nodes.findIndex(n => n.id === id), size: nodes.length }
    const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera: createCamera({ z: 0 }), time: 0 })
    expect(frame.edges.length).toBe(1) // premise: the finite spoke is still drawn
    expect(frame.nodes.map(n => n.id).sort()).toEqual(['hub', 'ok'])
    for (const n of frame.nodes) expect([n.x, n.y, n.depth, n.radius].every(Number.isFinite)).toBe(true)
    for (const e of frame.edges) expect([e.x1, e.y1, e.x2, e.y2].every(Number.isFinite)).toBe(true)
  })
})

describe('Frame-Holds-What-Is-Drawn: a word is never smaller than the smallest mark a layer draws, so the hit test covers the whole mark', () => {
  it('raises a far word to the least radius and leaves a near one as projected', () => {
    const { nodes, links } = randomGraph(80)
    const layout = fakeLayout(nodes)
    const pos = layout.positions()
    let raised = 0
    let kept = 0
    for (const z of [2000, 400]) {
      const camera = createCamera({ x: 0, y: 0, z, width: 1000, height: 800 })
      const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera, time: 0 })
      for (const d of frame.nodes) {
        const i = layout.indexOf(d.id)
        const p = project(camera, pos[3 * i], pos[3 * i + 1], pos[3 * i + 2], 0.5 * Math.cbrt(nodes.find(n => n.id === d.id)!.val))!
        expect(d.radius).toBeGreaterThanOrEqual(MIN_MARK_RADIUS)
        if (p.radius < MIN_MARK_RADIUS) raised++
        else {
          expect(d.radius).toBe(p.radius)
          kept++
        }
      }
    }
    expect(raised).toBeGreaterThan(20)
    expect(kept).toBeGreaterThan(20)
  })
})

describe('Frame-Holds-What-Is-Drawn: the pressed word, waiting out a double click, is marked as pressed', () => {
  it('marks exactly the word named by pressedId, and none without one', () => {
    const { nodes, links } = randomGraph(40)
    const layout = fakeLayout(nodes)
    const base = { nodes, links, layout, filters: noFilters, camera: facingAll(), time: 0 }
    const none = buildFrame(base)
    expect(none.nodes.length).toBeGreaterThan(10)
    expect(none.nodes.every(n => n.pressed === false)).toBe(true)
    const target = none.nodes[5].id
    const pressed = buildFrame({ ...base, pressedId: target })
    expect(pressed.nodes.filter(n => n.pressed).map(n => n.id)).toEqual([target])
    expect(buildFrame({ ...base, pressedId: 'no such word' }).nodes.every(n => !n.pressed)).toBe(true)
  })
})

// Rule: every drawn line names the link it draws, so a hit on a line finds its
// link even when an end is behind the viewer and has no drawn word.
describe('Edge-Knows-Its-Link: each line carries the index of its link in the input', () => {
  it('points each drawn line at the link whose ends it joins, under random filters', () => {
    let checked = 0
    for (let trial = 0; trial < 20; trial++) {
      const { nodes, links } = randomGraph(40)
      const layout = fakeLayout(nodes)
      const filters: FrameFilters = { hiddenRarities: new Set(RARITIES.filter(() => rand() < 0.4)), hiddenRelations: new Set(), reach: null }
      const frame = buildFrame({ nodes, links, layout, filters, camera: facingAll(), time: 0 })
      for (const e of frame.edges) {
        const l = links[e.link]
        expect(l).toBeDefined()
        expect([frame.nodes[e.a].id, frame.nodes[e.b].id]).toEqual([l.source, l.target])
        checked++
      }
    }
    expect(checked).toBeGreaterThan(200)
  })
})

describe('Forest-Looks-The-Same: a lit line carries the point its grounds hang from, 0.36 of the way from its source word', () => {
  /** Where the old renderer put a ground label: 0.36 along the link from its source, in world units. */
  const groundPoint = (layout: LayoutView, link: GraphLink) => {
    const p = layout.positions()
    const [a, b] = [layout.indexOf(link.source), layout.indexOf(link.target)]
    return [0, 1, 2].map(k => p[3 * a + k] + (p[3 * b + k] - p[3 * a + k]) * 0.36) as [number, number, number]
  }

  it('anchors the grounds of each lit line, and of no other, at the projection of that point', () => {
    const scene = forestScene()
    let anchored = 0
    let unlit = 0
    for (let trial = 0; trial < 30; trial++) {
      const layout = fakeLayout(scene.nodes)
      const camera = createCamera({ x: between(-50, 50), y: between(-50, 50), z: between(600, 1500), width: 900, height: 700 })
      const litSet = new Set(PATHS.filter(() => rand() < 0.5))
      const frame = buildFrame({ nodes: scene.nodes, links: scene.links, layout, filters: noFilters, camera, time: 0, forest: scene.info, lit: litSet })
      for (const e of frame.edges) {
        const link = scene.links[e.link]
        if (!e.lit) {
          expect(e.groundAt ?? null).toBeNull()
          unlit++
          continue
        }
        const [x, y, z] = groundPoint(layout, link)
        const p = project(camera, x, y, z, 0)!
        expect(e.groundAt).not.toBeNull()
        expect(e.groundAt!.x).toBeCloseTo(p.x, 6)
        expect(e.groundAt!.y).toBeCloseTo(p.y, 6)
        expect(e.groundAt!.depth).toBeCloseTo(p.depth, 6)
        anchored++
      }
    }
    expect(anchored).toBeGreaterThan(100)
    expect(unlit).toBeGreaterThan(100)
  })

  it('gives no anchor when that point is behind the viewer, though the line is still drawn', () => {
    const nodes: GraphNode[] = [
      { id: 'src', word: 'src', relationType: 'central', val: 4, order: 0 },
      { id: 'far', word: 'far', relationType: 'metaphor', val: 1, order: 1 },
    ]
    const links: GraphLink[] = [{
      source: 'src', target: 'far', relationType: 'metaphor', order: 1,
      metaphor: { grounds: ['steady'], pathKeys: ['p0'], forestSource: 'src', forestTarget: 'far' },
    }]
    const forest = new Map<string, ForestNodeInfo>([
      ['src', { role: 'source', forestId: 'src', depth: 0, pathKeys: ['p0'], live: false }],
      ['far', { role: 'endpoint', forestId: 'far', depth: 1, pathKeys: ['p0'], live: false }],
    ])
    // The source sits 100 behind the camera and the far word 100 ahead: the 0.36 point is 28 behind.
    const positions = Float32Array.from([0, 0, 100, 0, 0, -100])
    const layout: LayoutView = { positions: () => positions, indexOf: id => nodes.findIndex(n => n.id === id), size: 2 }
    const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera: createCamera({ z: 0 }), time: 0, forest, lit: new Set(['p0']) })
    expect(frame.edges.length).toBe(1)
    expect(frame.edges[0].lit).toBe(true)
    expect(frame.edges[0].groundAt).toBeNull()
    // Turned round, the same point is ahead and anchors the grounds.
    const back = buildFrame({ nodes, links, layout, filters: noFilters, camera: createCamera({ z: 0, yaw: Math.PI }), time: 0, forest, lit: new Set(['p0']) })
    expect(back.edges[0].groundAt).not.toBeNull()
  })
})

describe('Forest-Looks-The-Same: a ghost\'s label keeps its own fade, as the old inline opacity did, and shows in full only while hovered', () => {
  const nodes: GraphNode[] = [
    { id: 'src', word: 'src', relationType: 'central', val: 4, order: 0 },
    { id: 'litGhost', word: 'litGhost', relationType: 'synonym', val: 1, order: 1, ghost: true, rarity: 'common' },
    { id: 'pendGhost', word: 'pendGhost', relationType: 'synonym', val: 1, order: 1, ghost: true, rarity: 'common' },
    { id: 'fadeGhost', word: 'fadeGhost', relationType: 'synonym', val: 1, order: 1, ghost: true, rarity: 'common' },
    { id: 'pend', word: 'pend', relationType: 'metaphor', val: 1, order: 1 },
  ]
  const forest = new Map<string, ForestNodeInfo>([
    ['src', { role: 'source', forestId: 'src', depth: 0, pathKeys: ['p0'], live: false }],
    ['litGhost', { role: 'hop', forestId: 'litGhost', depth: 1, pathKeys: ['p0'], live: false }],
    ['pendGhost', { role: 'hop', forestId: 'pendGhost', depth: 1, pathKeys: [], live: false, stream: 'pending' }],
    ['fadeGhost', { role: 'hop', forestId: 'fadeGhost', depth: 1, pathKeys: [], live: false, stream: 'fading', fadeUntil: 300 }],
    ['pend', { role: 'hop', forestId: 'pend', depth: 1, pathKeys: [], live: false, stream: 'pending' }],
  ])
  const layout = fakeLayout(nodes)
  const label = (id: string, extra: Partial<Parameters<typeof buildFrame>[0]>) =>
    buildFrame({ nodes, links: [], layout, filters: noFilters, camera: facingAll(), time: 0, forest, ...extra }).nodes.find(n => n.id === id)!.labelOpacity

  it('draws a lit ghost at its fade, an unjudged ghost at its fade over the 0.75, and a dropped ghost by its fade-out', () => {
    for (const level of [0, 0.35, 1]) {
      const fades = new Map(['litGhost', 'pendGhost', 'fadeGhost'].map(id => [id, level]))
      const g = ghostAlphas(level).label
      expect(label('litGhost', { ghostFades: fades, lit: new Set(['p0']) })).toBeCloseTo(g, 3)
      // Unjudged words are off every lit path, so with one lit they dim, as the old inline opacity dimmed them.
      expect(label('pendGhost', { ghostFades: fades })).toBeCloseTo(g, 3)
      // 0.61: the faintest the hop label colour reads at 4.5:1 on its halo and the stage.
      expect(label('pendGhost', { ghostFades: fades, lit: new Set(['p0']) })).toBeCloseTo(g * 0.61, 3)
      expect(label('fadeGhost', { ghostFades: fades, time: 300 - FOREST_FADE_MS / 2 })).toBeCloseTo(0.5, 3)
    }
    // A word that is not a ghost keeps the stylesheet's 0.75 while unjudged.
    expect(label('pend', { lit: new Set(['p0']) })).toBe(0.75)
  })

  it('shows a hovered ghost\'s label in full, whatever its stream or emphasis, and only that one', () => {
    const fades = new Map(['litGhost', 'pendGhost', 'fadeGhost'].map(id => [id, 0.2]))
    for (const id of ['litGhost', 'pendGhost', 'fadeGhost']) {
      for (const lit of [null, new Set(['p0']), new Set(['p9'])]) {
        expect(label(id, { ghostFades: fades, lit, hoverId: id, time: 300 - FOREST_FADE_MS / 2 }), id).toBe(1)
        expect(label(id, { ghostFades: fades, lit, hoverId: 'src', time: 300 - FOREST_FADE_MS / 2 }), id).toBeLessThan(1)
      }
    }
    // Hover does not lift a word that is not a ghost.
    expect(label('pend', { hoverId: 'pend' })).toBe(0.75)
  })
})

describe('Forest-Looks-The-Same: a spark thrown along an unjudged line runs from its source word to the far end, then is gone', () => {
  const nodes: GraphNode[] = [
    { id: 'src', word: 'src', relationType: 'central', val: 4, order: 0 },
    { id: 'a', word: 'a', relationType: 'metaphor', val: 1, order: 1 },
    { id: 'b', word: 'b', relationType: 'metaphor', val: 1, order: 1 },
  ]
  const mark = (target: string, stream: 'pending' | 'kept'): GraphLink => ({
    source: 'src', target, relationType: 'metaphor', order: 1,
    metaphor: { grounds: ['edge'], pathKeys: [], forestSource: 'src', forestTarget: target, stream },
  })
  const links = [mark('a', 'pending'), mark('b', 'kept')]
  const forest = new Map<string, ForestNodeInfo>([
    ['src', { role: 'source', forestId: 'src', depth: 0, pathKeys: [], live: false }],
    ['a', { role: 'endpoint', forestId: 'a', depth: 1, pathKeys: [], live: false, stream: 'pending' }],
    ['b', { role: 'endpoint', forestId: 'b', depth: 1, pathKeys: [], live: false, stream: 'kept' }],
  ])
  const layout = fakeLayout(nodes)
  const sparks = new Map([[flickerKey(links[0]), [1000, 2500]], [flickerKey(links[1]), [1000]]])
  const build = (time: number, reducedMotion = false) =>
    buildFrame({ nodes, links, layout, filters: noFilters, camera: facingAll(), time, forest, sparks, reducedMotion })
  const toward = (f: Frame, id: string) => f.edges.find(e => f.nodes[e.b].id === id)!

  it('places each spark at the share of the line it has run, at the line\'s spark speed', () => {
    const speed = toward(build(0), 'b').particleSpeed
    expect(SPARK_MS).toBeCloseTo(1 / speed, 6)
    for (const time of [1000, 1800, 2500, 3000, 1000 + SPARK_MS - 1]) {
      const want = [1000, 2500].map(t0 => (time - t0) * speed).filter(t => t >= 0 && t < 1)
      expect(toward(build(time), 'a').sparks ?? []).toEqual(want)
    }
    // Run out: the first spark is gone once it reaches the far end.
    expect(toward(build(1000 + SPARK_MS), 'a').sparks).toEqual([(1000 + SPARK_MS - 2500) * speed])
    expect(toward(build(2500 + SPARK_MS), 'a').sparks ?? []).toEqual([])
  })

  it('throws none along a judged line, and none when motion is reduced', () => {
    expect(toward(build(1500), 'b').sparks ?? []).toEqual([])
    expect(toward(build(1500, true), 'a').sparks ?? []).toEqual([])
    expect(toward(buildFrame({ nodes, links, layout, filters: noFilters, camera: facingAll(), time: 1500, forest }), 'a').sparks ?? []).toEqual([])
  })
})

// Rule: forest motion runs at full speed through the quiet window after the
// last change, then slows to a stop with no jolt and no jump, and stays still.
describe('Forest-Motion-Settles: the motion clock runs, eases and stops', () => {
  const Q = MOTION_QUIET_MS
  const E = MOTION_EASE_MS

  it('runs at full speed through the quiet window and stands still after the ease, wherever the clock is read', () => {
    for (const t of [-500, 0, 16, Q / 2, Q]) {
      expect(motionRate(t)).toBe(1)
      expect(motionRun(t)).toBeCloseTo(t, 9)
    }
    for (const t of [Q + E, Q + E + 1, 1e9, Infinity]) {
      expect(motionRate(t)).toBe(0)
      expect(motionRun(t)).toBeCloseTo(motionRun(Q + E), 9)
    }
  })

  it('slows without a jolt: the speed only falls, eases out of full and into still, and the run is the speed summed', () => {
    let last = 1
    for (let t = Q; t <= Q + E; t += E / 200) {
      const rate = motionRate(t)
      expect(rate).toBeLessThanOrEqual(last)
      last = rate
      // The run grows by the speed: a 1 ms step moves it by the rate at its middle.
      expect(motionRun(t + 0.5) - motionRun(t - 0.5)).toBeCloseTo(motionRate(t), 4)
    }
    // No jolt at either end: a sixtieth into the ease it has barely slowed, and a sixtieth before the end it has barely any speed left.
    expect(motionRate(Q + E / 60)).toBeGreaterThan(0.99)
    expect(motionRate(Q + E - E / 60)).toBeLessThan(0.01)
    expect(motionRate(Q + E / 2)).toBeCloseTo(0.5, 9)
  })
})

// Rule: buildFrame places the dots on judged forest lines by the motion clock and
// gives them the motion rate's speed, so at rate 0 they hold still where the clock left them.
describe('Forest-Motion-Settles: the dots run on the motion clock', () => {
  const nodes: GraphNode[] = [
    { id: 'src', word: 'src', relationType: 'central', val: 4, order: 0 },
    { id: 'a', word: 'a', relationType: 'metaphor', val: 1, order: 1 },
    { id: 'b', word: 'b', relationType: 'metaphor', val: 1, order: 1 },
  ]
  const mark = (target: string, stream: 'pending' | 'kept'): GraphLink => ({
    source: 'src', target, relationType: 'metaphor', order: 1,
    metaphor: { grounds: ['edge'], pathKeys: [], forestSource: 'src', forestTarget: target, stream },
  })
  const links = [mark('a', 'pending'), mark('b', 'kept')]
  const forest = new Map<string, ForestNodeInfo>([
    ['src', { role: 'source', forestId: 'src', depth: 0, pathKeys: [], live: false }],
    ['a', { role: 'endpoint', forestId: 'a', depth: 1, pathKeys: [], live: false, stream: 'pending' }],
    ['b', { role: 'endpoint', forestId: 'b', depth: 1, pathKeys: [], live: false, stream: 'kept' }],
  ])
  const layout = fakeLayout(nodes)
  const build = (extra: Partial<Parameters<typeof buildFrame>[0]>) =>
    buildFrame({ nodes, links, layout, filters: noFilters, camera: facingAll(), time: 50_000, forest, ...extra })
  const toward = (f: Frame, id: string) => f.edges.find(e => f.nodes[e.b].id === id)!
  const SPEED = 1 / SPARK_MS
  const share = (ms: number) => ms * SPEED - Math.floor(ms * SPEED)

  it('places the dots by the motion clock, or by the time when there is none', () => {
    const kept = toward(build({}), 'b')
    expect(kept.particles).toBe(2) // the baseline is real: the line has dots
    expect(kept.particleAt).toBeCloseTo(share(50_000), 9)
    for (const motionTime of [0, 1234, 7300.5]) expect(toward(build({ motionTime }), 'b').particleAt).toBeCloseTo(share(motionTime), 9)
  })

  it('gives the dots the motion rate\'s speed, and none once settled, where the clock left them', () => {
    expect(toward(build({}), 'b').particleSpeed).toBeCloseTo(SPEED, 12)
    expect(toward(build({ motionRate: 0.25 }), 'b').particleSpeed).toBeCloseTo(SPEED / 4, 12)
    const still = toward(build({ motionTime: 7300.5, motionRate: 0 }), 'b')
    expect([still.particleSpeed, still.particleAt]).toEqual([0, toward(build({ motionTime: 7300.5 }), 'b').particleAt])
    expect(toward(build({ motionTime: 7300.5, motionRate: 0, lit: new Set(['x']) }), 'b').particleSpeed).toBe(0)
  })

  it('keeps an unjudged line\'s still dots evenly spaced under reduced motion, whatever the clock says', () => {
    const e = toward(build({ reducedMotion: true, motionTime: 1234, motionRate: 1 }), 'a')
    expect([e.particles, e.particleSpeed, e.particleAt]).toEqual([6, 0, 0])
  })
})

describe('Polish: home, loading and label size reach the frame', () => {
  it('marks only the central word as home, only the named words as loading, and sizes each label by its depth', () => {
    const { nodes, links } = randomGraph(60)
    const layout = fakeLayout(nodes)
    const camera = facingAll()
    const loadingIds = new Set([nodes[3].id, nodes[7].id])
    const frame = buildFrame({ nodes, links, layout, filters: noFilters, camera, time: 0, loadingIds, labelDepth: 2000 })
    expect(frame.nodes.length).toBeGreaterThan(10)
    const byId = new Map(nodes.map(n => [n.id, n]))
    for (const n of frame.nodes) {
      expect(n.home).toBe(byId.get(n.id)!.relationType === 'central')
      expect(n.loading).toBe(loadingIds.has(n.id))
      expect(n.labelScale).toBe(labelScaleAt(n.depth, 2000, LABEL_STYLES[n.kind].pill))
      expect(n.labelFade).toBe(1)
    }
    expect(frame.nodes.filter(n => n.home).length).toBe(1)
    expect(frame.nodes.filter(n => n.loading).length).toBe(2)
    // Depths differ, so sizes do: the scale is not a constant.
    expect(new Set(frame.nodes.map(n => n.labelScale)).size).toBeGreaterThan(5)
  })

  it('with no label depth or loading words given, every label is its own size and nothing is loading', () => {
    const { nodes, links } = randomGraph(30)
    const frame = buildFrame({ nodes, links, layout: fakeLayout(nodes), filters: noFilters, camera: facingAll(), time: 0 })
    for (const n of frame.nodes) {
      expect(n.labelScale).toBe(1)
      expect(n.loading).toBe(false)
    }
  })
})

describe('Words-Bloom-In: a word new to the graph is drawn at its bloom, every other word as before', () => {
  // Rule: a word with a bloom start is drawn at that bloom's share of its full
  // size, opacity and label; a word with none is drawn exactly as with no blooms.
  // The shares are worked by hand from the cubic ease-out over 400 ms (200 ms
  // under reduced motion): 1 - 0.5^3 = 0.875 halfway, 1 - 0.9^3 = 0.271 a tenth in.
  const scene = () => {
    const nodes: GraphNode[] = [
      { id: 'c', word: 'c', relationType: 'central', val: 8, order: 0 },
      ...['a', 'b', 'd', 'e', 'f'].map((id): GraphNode => ({ id, word: id, relationType: 'synonym', val: 4, order: 1, rarity: 'common' })),
    ]
    const links: GraphLink[] = nodes.slice(1).map(n => ({ source: 'c', target: n.id, relationType: 'synonym', order: 1 }))
    return { nodes, links, layout: fakeLayout(nodes, 200), filters: noFilters, camera: facingAll(), time: 5000 }
  }
  const byId = (f: Frame) => new Map(f.nodes.map(n => [n.id, n]))

  it('grows a new word from nothing, holds its label until most grown, and leaves the rest alone', () => {
    const base = scene()
    const full = byId(buildFrame(base))
    const blooms = new Map([['a', 5000], ['b', 4960], ['d', 4800], ['e', 4600], ['f', 5100]])
    const f = byId(buildFrame({ ...base, blooms }))
    expect(full.get('a')!.radius).toBeGreaterThan(0)
    expect(full.get('a')!.labelOpacity).toBeGreaterThan(0)
    // Just started, and still waiting its turn: nothing drawn.
    for (const id of ['a', 'f']) {
      expect(f.get(id)!.radius).toBe(0)
      expect(f.get(id)!.opacity).toBe(0)
      expect(f.get(id)!.labelOpacity).toBe(0)
    }
    // A tenth in: small, faint, no label yet.
    expect(f.get('b')!.radius).toBeCloseTo(full.get('b')!.radius * 0.271, 6)
    expect(f.get('b')!.opacity).toBeCloseTo(full.get('b')!.opacity * 0.271, 6)
    expect(f.get('b')!.labelOpacity).toBe(0)
    // Halfway: most of the way grown, its label let through in full (labels.ts eases it in).
    expect(f.get('d')!.radius).toBeCloseTo(full.get('d')!.radius * 0.875, 6)
    expect(f.get('d')!.opacity).toBeCloseTo(full.get('d')!.opacity * 0.875, 6)
    expect(f.get('d')!.labelOpacity).toBe(full.get('d')!.labelOpacity)
    // Done: in full.
    expect(f.get('e')).toEqual(full.get('e'))
    // Negative twin: the central word has no bloom and is drawn as before.
    expect(f.get('c')).toEqual(full.get('c'))
  })

  // Rule: a line is drawn no more opaque than the less grown of its two words,
  // so the lines grow in with their words instead of appearing all at once.
  it('fades a line in with the newer of its two words, and leaves other lines alone', () => {
    const base = scene()
    base.links.push({ source: 'a', target: 'd', relationType: 'similar', order: 2 })
    const lineTo = (f: Frame, a: string, b: string) => f.edges.find(e => f.nodes[e.a]?.id === a && f.nodes[e.b]?.id === b)!
    const full = buildFrame(base)
    const f = buildFrame({ ...base, blooms: new Map([['a', 5000], ['d', 4800], ['e', 4600]]) })
    expect(lineTo(full, 'c', 'a').opacity).toBeGreaterThan(0)
    expect(lineTo(f, 'c', 'a').opacity).toBe(0)
    expect(lineTo(f, 'c', 'd').opacity).toBeCloseTo(lineTo(full, 'c', 'd').opacity * 0.875, 6)
    // Between a word just started and one halfway, the line follows the one just started.
    expect(lineTo(f, 'a', 'd').opacity).toBe(0)
    expect(lineTo(f, 'c', 'e')).toEqual(lineTo(full, 'c', 'e'))
    // Negative twin: a line between words that are not blooming is drawn as before.
    expect(lineTo(f, 'c', 'b')).toEqual(lineTo(full, 'c', 'b'))
  })

  it('under reduced motion draws a new word full size from the start and only fades it in, label too', () => {
    const base = { ...scene(), reducedMotion: true }
    const full = byId(buildFrame(base))
    const f = byId(buildFrame({ ...base, blooms: new Map([['a', 5000], ['b', 4900]]) }))
    expect(f.get('a')!.radius).toBe(full.get('a')!.radius)
    expect(f.get('a')!.opacity).toBe(0)
    expect(f.get('a')!.labelOpacity).toBe(0)
    expect(f.get('b')!.radius).toBe(full.get('b')!.radius)
    expect(f.get('b')!.opacity).toBeCloseTo(full.get('b')!.opacity * 0.875, 6)
    expect(f.get('b')!.labelOpacity).toBeCloseTo(full.get('b')!.labelOpacity * 0.875, 6)
    expect(f.get('c')).toEqual(full.get('c'))
  })
})
