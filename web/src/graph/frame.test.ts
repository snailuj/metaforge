import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import type { GraphLink, GraphNode, Rarity, RelationType } from './types'
import { createCamera, project } from './camera'
import { buildFrame, type FrameFilters, type LayoutView } from './frame'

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

describe('Frame-Holds-What-Is-Drawn: the frame lists every word the filters allow and no other, each with a screen position', () => {
  // The oracle restates the browse rules plainly, without the code's helpers.
  const allowed = (n: GraphNode, f: FrameFilters) =>
    n.relationType === 'metaphor' ? false
      : n.relationType === 'central' ? true
        : !(f.reach && !f.reach.has(n.id)) && !f.hiddenRarities.has(n.rarity ?? 'unusual')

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
      expect([d.x, d.y, d.depth, d.radius]).toEqual([p.x, p.y, p.depth, p.radius])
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

describe('Frame-Holds-What-Is-Drawn: a line is listed only when its relation is shown and both of its words are in the frame', () => {
  const metaphorInfo = { grounds: ['g'], pathKeys: [], forestSource: 'a', forestTarget: 'b' }

  it('lists each such line once, indexed to its two words', () => {
    let listed = 0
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
      const inFrame = new Set(frame.nodes.map(n => n.id))
      const end = (e: unknown) => (typeof e === 'string' ? e : (e as GraphNode).id)
      const want = links
        .filter(l => !l.metaphor && !filters.hiddenRelations.has(l.relationType) && inFrame.has(end(l.source)) && inFrame.has(end(l.target)))
        .map(l => `${end(l.source)}>${end(l.target)}`)
        .sort()
      const got = frame.edges.map(e => `${frame.nodes[e.a].id}>${frame.nodes[e.b].id}`).sort()
      expect(got).toEqual(want)
      listed += want.length
      dropped += links.length - want.length
    }
    expect(listed).toBeGreaterThan(300)
    expect(dropped).toBeGreaterThan(300)
  })
})
