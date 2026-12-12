import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mulberry32 } from '@/lib/random'
import type { GraphLink, GraphNode, Rarity } from './types'
import { createCamera } from './camera'
import { buildFrame, flickerKey, type Frame, type FrameInput, type LayoutView } from './frame'
import { FOREST_FADE_MS, type ForestNodeInfo } from './forest'
import { FOREST_COLOURS } from './colours'
import { placeLabels } from './labels'
import { stepFlicker, FLICKER_ALPHA, STREAM_TICK_MS, type FlickerSpell } from './flicker'
import { createCanvasLayer } from './render/canvas2d'

// Forest-Looks-The-Same, the plan's rule (docs/plans/2026-11-19-canvas-graph-switch.md,
// build steps): a lit path shows its grounds and dims every label off the path,
// and an unjudged path flickers until judged. Checked on what the canvas paints,
// over seeded random forests laid over a thesaurus graph.

const VIEW = { width: 1000, height: 800 }
const GROUND_WORDS = ['slow', 'warmth', 'that', 'lasts', 'holds', 'its', 'shape', 'under', 'weight', 'for', 'years']
const RARITIES: Rarity[] = ['common', 'unusual', 'rare']

interface Scene {
  nodes: GraphNode[]
  links: GraphLink[]
  info: Map<string, ForestNodeInfo>
  /** Path keys, each a route from the source to an endpoint. */
  paths: string[]
  layout: LayoutView
}

const pickOf = (rand: () => number) => <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]
const groundOf = (rand: () => number) => () => Array.from({ length: 1 + Math.floor(rand() * 5) }, () => pickOf(rand)(GROUND_WORDS)).join(' ')

/** Two to five routes of zero to two shared hops each, from the source to their own endpoint. */
function randomRoutes(rand: () => number): string[][] {
  const pick = pickOf(rand)
  const routes: string[][] = []
  const hops: string[] = []
  const routeCount = 2 + Math.floor(rand() * 4)
  for (let r = 0; r < routeCount; r++) {
    const route = ['src']
    const steps = Math.floor(rand() * 3)
    for (let k = 0; k < steps; k++) {
      const reuse = hops.filter(h => !route.includes(h))
      const hop = reuse.length > 0 && rand() < 0.4 ? pick(reuse) : `hop${hops.length}`
      if (!hops.includes(hop)) hops.push(hop)
      route.push(hop)
    }
    route.push(`end${r}`)
    routes.push(route)
  }
  return routes
}

const keyOf = (r: number) => `p${r}`

/** The path keys through each word, and through each link (keyed "source>target"). */
function keysThrough(routes: readonly string[][]) {
  const through = new Map<string, string[]>()
  const linkKeys = new Map<string, string[]>()
  routes.forEach((route, r) => route.forEach((id, i) => {
    through.set(id, [...(through.get(id) ?? []), keyOf(r)])
    if (i > 0) {
      const k = `${route[i - 1]}>${id}`
      linkKeys.set(k, [...(linkKeys.get(k) ?? []), keyOf(r)])
    }
  }))
  return { through, linkKeys }
}

/** The kept forest: its words, their forest info, and a link per step carrying grounds. */
function forestOfRoutes(rand: () => number, routes: readonly string[][]) {
  const ground = groundOf(rand)
  const { through, linkKeys } = keysThrough(routes)
  const nodes: GraphNode[] = [{ id: 'src', word: 'source', relationType: 'central', val: 6, order: 0 }]
  const info = new Map<string, ForestNodeInfo>()
  for (const [id, keys] of through) {
    const role = id === 'src' ? 'source' : id.startsWith('end') ? 'endpoint' : 'hop'
    if (id !== 'src') nodes.push({ id, word: `word ${id}`, relationType: 'metaphor', val: 1, order: 1 })
    info.set(id, { role, forestId: id, depth: 1, pathKeys: [...new Set(keys)], live: role === 'endpoint' && rand() < 0.5 })
  }
  const links: GraphLink[] = [...linkKeys].map(([k, keys]) => {
    const [source, target] = k.split('>')
    const grounds = Array.from({ length: 1 + Math.floor(rand() * 2) }, ground)
    return { source, target, relationType: 'metaphor', order: 1, metaphor: { grounds, pathKeys: [...new Set(keys)], forestSource: source, forestTarget: target } }
  })
  return { nodes, links, info }
}

/** Unjudged and dropped stream marks hung off the forest: no kept path runs through them, so no lit set lights them. */
function addStreamMarks(rand: () => number, time: number, { nodes, links, info }: ReturnType<typeof forestOfRoutes>): void {
  const pick = pickOf(rand)
  const ground = groundOf(rand)
  const forestIds = [...info.keys()]
  for (let i = 0; i < 1 + Math.floor(rand() * 3); i++) {
    const stream = rand() < 0.6 ? 'pending' : 'fading'
    // A dropped mark is part way through its fade, never at its very start.
    const fadeUntil = stream === 'fading' ? time + FOREST_FADE_MS * (0.05 + 0.9 * rand()) : undefined
    const id = `${stream}${i}`
    const from = pick(forestIds)
    nodes.push({ id, word: `word ${id}`, relationType: 'metaphor', val: 1, order: 1 })
    info.set(id, { role: rand() < 0.5 ? 'hop' : 'endpoint', forestId: id, depth: 2, pathKeys: [], live: false, stream, fadeUntil })
    links.push({ source: from, target: id, relationType: 'metaphor', order: 1, metaphor: { grounds: [ground()], pathKeys: [], forestSource: from, forestTarget: id, stream, fadeUntil } })
  }
}

/** The thesaurus graph round the source, ghosts included. */
function addThesaurus(rand: () => number, nodes: GraphNode[], links: GraphLink[]): void {
  const pick = pickOf(rand)
  for (let i = 0; i < 6 + Math.floor(rand() * 8); i++) {
    const id = `t${i}`
    nodes.push({ id, word: `thesaurus ${i}`, relationType: 'synonym', val: 1 + rand() * 4, order: 1, rarity: pick(RARITIES), ghost: rand() < 0.15 })
    links.push({ source: 'src', target: id, relationType: 'synonym', order: 1 })
  }
}

/**
 * A forest as forestToGraph indexes one: a source, routes of one to three steps
 * through shared hops to endpoints, each word and link carrying the keys of the
 * routes through it. Unjudged and dropped stream marks hang off it, and a
 * thesaurus graph, ghosts included, sits round the source.
 */
function randomScene(rand: () => number, time: number): Scene {
  const routes = randomRoutes(rand)
  const forest = forestOfRoutes(rand, routes)
  addStreamMarks(rand, time, forest)
  addThesaurus(rand, forest.nodes, forest.links)
  const { nodes, links, info } = forest

  const positions = new Float32Array(3 * nodes.length).map(() => (rand() - 0.5) * 520)
  positions.set([0, 0, 0], 0)
  const index = new Map(nodes.map((n, i) => [n.id, i]))
  return { nodes, links, info, paths: routes.map((_, r) => keyOf(r)), layout: { positions: () => positions, indexOf: id => index.get(id) ?? -1, size: nodes.length } }
}

/** A recording 2D context: each fillText with the alpha and colour it was painted in, and each stroke's alpha. */
function recorder() {
  const state: Record<string, unknown> = { globalAlpha: 1 }
  const texts: Array<{ text: string; alpha: number; fill: string }> = []
  const ctx = new Proxy({}, {
    get(_t, p: string) {
      if (p === 'measureText') return (s: string) => ({ width: s.length * 7 })
      if (p === 'createRadialGradient') return () => ({ addColorStop() {} })
      if (p === 'fillText') return (s: string) => { texts.push({ text: s, alpha: state.globalAlpha as number, fill: String(state.fillStyle) }) }
      if (p === 'clearRect') return () => { texts.length = 0 }
      if (p in state) return state[p]
      return () => {}
    },
    set(_t, p: string, v) {
      state[p] = v
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  return { ctx, texts }
}

function paint(scene: Scene, input: Partial<FrameInput>, time: number) {
  const rec = recorder()
  const layer = createCanvasLayer({ context: () => rec.ctx, makeCanvas: () => ({ canvas: {} as CanvasImageSource, ctx: recorder().ctx }), fonts: null })
  layer.mount(document.createElement('div'))
  layer.resize(VIEW.width, VIEW.height, 1)
  const frame = buildFrame({
    nodes: scene.nodes, links: scene.links, layout: scene.layout, time, forest: scene.info,
    filters: { hiddenRarities: new Set(), hiddenRelations: new Set(), reach: null },
    camera: createCamera({ z: 900, ...VIEW }), ...input,
  })
  placeLabels(frame, layer.measure, null, { viewport: VIEW })
  layer.draw(frame)
  // Labels are unique strings, so each word's painted alpha can be read back.
  const alphaOf = new Map(rec.texts.map(t => [t.text, t.alpha]))
  const fillOf = new Map(rec.texts.map(t => [t.text, t.fill]))
  return { frame, texts: rec.texts, alphaOf, fillOf }
}

const isCentre = (kind: string) => kind === 'central' || kind === 'forest-source'
const onScreen = (p: { x: number; y: number }) => p.x >= 0 && p.x <= VIEW.width && p.y >= 0 && p.y <= VIEW.height

type Painted = ReturnType<typeof paint>
interface Tally { groundsShown: number; onPath: number; offPath: number; hops: number }

/** A hover, focus or selection lights one route, or every route through a word. */
function randomLit(rand: () => number, scene: Scene): Set<string> {
  if (rand() < 0.6) return new Set([scene.paths[Math.floor(rand() * scene.paths.length)]])
  return new Set(scene.info.get([...scene.info.keys()].filter(id => id.startsWith('hop') || id.startsWith('end'))[0])!.pathKeys)
}

/** Every lit line with its anchor on screen has its rows painted at full strength, and no unlit line shows any. */
function checkGrounds(shown: Painted, trial: number, tally: Tally): void {
  for (const e of shown.frame.edges) {
    if (!e.lit) {
      expect(e.labelBox ?? null).toBeNull()
      continue
    }
    if (!e.groundAt || !onScreen(e.groundAt)) continue
    expect(e.labelBox, `trial ${trial}: lit line ${e.link} shows its grounds`).not.toBeNull()
    for (const row of e.labelRows!) {
      expect(shown.alphaOf.get(row)).toBe(1)
      expect(shown.fillOf.get(row)).toBe('#9fd9e6')
    }
    tally.groundsShown++
  }
}

/** Every drawn label on the path is brighter than every drawn label off it, and lighting never brightens one off it. */
function checkLabels(shown: Painted, unlit: Painted, trial: number, tally: Tally): void {
  const drawn = shown.frame.nodes.filter(n => n.labelBox && !isCentre(n.kind))
  const litAlphas = drawn.filter(n => n.lit).map(n => shown.alphaOf.get(n.label)!)
  const dimmest = Math.min(...litAlphas)
  for (const n of drawn) {
    const alpha = shown.alphaOf.get(n.label)
    expect(alpha, `trial ${trial}: ${n.id} is painted`).toBeDefined()
    if (n.lit) {
      tally.onPath++
      continue
    }
    if (litAlphas.length > 0) expect(alpha!, `trial ${trial}: ${n.id} is off the path`).toBeLessThan(dimmest)
    // Dims every label not unjudged or dropped.
    const before = unlit.alphaOf.get(n.label)
    if (before !== undefined) {
      if (n.pending || n.fading) expect(alpha!).toBeLessThanOrEqual(before)
      else expect(alpha!).toBeLessThan(before)
    }
    tally.offPath++
  }
}

/** Hop labels keep the hop label colour, and a lit hop's is the endpoint's white. */
function checkHopColours(shown: Painted, tally: Tally): void {
  const drawn = shown.frame.nodes.filter(n => n.labelBox && !isCentre(n.kind))
  for (const n of drawn.filter(d => d.kind === 'forest-hop')) {
    expect(shown.fillOf.get(n.label)).toBe(n.lit ? FOREST_COLOURS.endpoint : FOREST_COLOURS.hopLabel)
    tally.hops++
  }
}

// The stage the canvas is drawn over: mf-force-graph's .stage paints
// --colour-bg-primary. Read from the token file, so a new background is checked too.
const STAGE = /--colour-bg-primary:\s*(#[0-9a-f]{6});/i.exec(readFileSync(resolve(__dirname, '../styles/tokens.css'), 'utf-8'))![1]

// WCAG 2 contrast, restated here so what the canvas paints is checked against the standard rather than against the code.
const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const luminance = (c: number[]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
/** Contrast of `hex` painted at `alpha` over `under`, against `under` itself. */
function contrastOver(hex: string, alpha: number, under: string): number {
  const f = rgb(hex)
  const b = rgb(under)
  const [hi, lo] = [luminance(f.map((v, i) => b[i] + (v - b[i]) * alpha)), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// The halo the canvas strokes under a label, read from its token. It is
// stroked at the label's own opacity, so its strength scales with the label's.
const HALO = /--colour-forest-label-bg:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\);/i
  .exec(readFileSync(resolve(__dirname, '../styles/tokens.css'), 'utf-8'))!
const HALO_RGB = [1, 2, 3].map(i => Number(HALO[i]))
const HALO_ALPHA = Number(HALO[4])
const blend = (fg: number[], bg: number[], a: number) => fg.map((v, i) => bg[i] + (v - bg[i]) * a)
const ratio = (x: number[], y: number[]) => {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p)
  return (hi + 0.05) / (lo + 0.05)
}
/** The glyph's colour: `hex` at `alpha` over the halo, itself stroked at `alpha` over the stage. */
const glyphOf = (hex: string, alpha: number) => blend(rgb(hex), blend(HALO_RGB, rgb(STAGE), HALO_ALPHA * alpha), alpha)
/**
 * The worse of the glyph's contrast against the halo round it and against the
 * bare stage, which shows 2 px from the glyph where the halo ends.
 */
function labelContrast(hex: string, alpha: number): number {
  const halo = blend(HALO_RGB, rgb(STAGE), HALO_ALPHA * alpha)
  return Math.min(ratio(glyphOf(hex, alpha), halo), ratio(glyphOf(hex, alpha), rgb(STAGE)))
}

/** Labels that keep their own strength: not the centre's, an unjudged word's (0.75), a dropped word's or a ghost's (each fades by design). */
const settledLabels = (p: Painted) =>
  p.frame.nodes.filter(n => n.labelBox && !n.ghost && !n.pending && !n.fading && !isCentre(n.kind))

// Rule: lighting a path, or showing a forest, dims a label only as far as it
// still meets 4.5:1 against its halo and the bare stage beside it (the UX floor for text
// under 18px, as every label is). A label dimmed for a lit path is the faintest
// that does; a receded one sits brighter.
describe('Labels-Stay-Readable: every label off a lit path, and every receded one, reads at 4.5:1 against its halo and the stage', () => {
  it('measures as the standard does: white on black is 21:1, a colour on itself 1:1', () => {
    expect(contrastOver('#ffffff', 1, '#000000')).toBeCloseTo(21, 6)
    expect(contrastOver('#777777', 1, '#777777')).toBe(1)
    expect(STAGE).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it('paints each label off the lit path at the faintest strength that reads, and each receded one readable and brighter', () => {
    const rand = mulberry32(0x7eada1)
    let dimmed = 0
    let receded = 0
    for (let trial = 0; trial < 150; trial++) {
      const time = 10_000
      const scene = randomScene(rand, time)
      const shown = paint(scene, { lit: randomLit(rand, scene) }, time)
      const unlit = paint(scene, {}, time)
      for (const n of settledLabels(shown).filter(d => !d.lit)) {
        const [alpha, fill] = [shown.alphaOf.get(n.label)!, shown.fillOf.get(n.label)!]
        expect(labelContrast(fill, alpha), `trial ${trial}: ${n.id} in ${fill} at ${alpha}`).toBeGreaterThanOrEqual(4.5)
        expect(labelContrast(fill, alpha - 0.01), `trial ${trial}: ${n.id} could dim further`).toBeLessThan(4.5)
        dimmed++
      }
      for (const n of settledLabels(unlit).filter(d => (RARITIES as string[]).includes(d.kind))) {
        const [alpha, fill] = [unlit.alphaOf.get(n.label)!, unlit.fillOf.get(n.label)!]
        expect(alpha, `trial ${trial}: ${n.id} recedes`).toBeLessThan(1)
        expect(labelContrast(fill, alpha), `trial ${trial}: ${n.id} in ${fill} at ${alpha}`).toBeGreaterThanOrEqual(4.5)
        receded++
      }
    }
    expect(dimmed).toBeGreaterThan(500)
    expect(receded).toBeGreaterThan(500)
  })

  it('paints a lit label brighter than the same label off the path, for every label colour', () => {
    const rand = mulberry32(0x1ab311)
    const seen = new Set<string>()
    for (let trial = 0; trial < 150; trial++) {
      const time = 10_000
      const scene = randomScene(rand, time)
      const lit = randomLit(rand, scene)
      const on = paint(scene, { lit }, time)
      // Every route lit but none: the same words, each off the path.
      const off = paint(scene, { lit: new Set(['no-such-path']) }, time)
      for (const n of settledLabels(on).filter(d => d.lit)) {
        const offAlpha = off.alphaOf.get(n.label)
        if (offAlpha === undefined) continue
        const offFill = off.fillOf.get(n.label)!
        const [onFill, onAlpha] = [on.fillOf.get(n.label)!, on.alphaOf.get(n.label)!]
        expect(luminance(glyphOf(onFill, onAlpha)), `trial ${trial}: ${n.id} lit in ${onFill} at ${onAlpha}, off in ${offFill} at ${offAlpha}`)
          .toBeGreaterThan(luminance(glyphOf(offFill, offAlpha)))
        seen.add(offFill)
      }
    }
    // Only forest words sit on a path, so these two are every colour a lit label can have off it.
    expect([...seen].sort()).toEqual([FOREST_COLOURS.hopLabel, FOREST_COLOURS.endpoint].sort())
  })

  it('takes the halo from the token the canvas mirrors', () => {
    expect(HALO_RGB).toEqual([10, 22, 36])
    expect(HALO_ALPHA).toBe(0.86)
  })
})

describe('Forest-Looks-The-Same: a lit path shows its grounds and dims every label off the path', () => {
  it('paints every lit line\'s grounds, and paints each label off the path dimmer than each on it and than it was unlit', () => {
    const rand = mulberry32(0x4f0e57)
    const tally: Tally = { groundsShown: 0, onPath: 0, offPath: 0, hops: 0 }
    for (let trial = 0; trial < 150; trial++) {
      const time = 10_000
      const scene = randomScene(rand, time)
      const lit = randomLit(rand, scene)
      const shown = paint(scene, { lit }, time)
      const unlit = paint(scene, {}, time)
      checkGrounds(shown, trial, tally)
      checkLabels(shown, unlit, trial, tally)
      checkHopColours(shown, tally)
    }
    expect(tally.groundsShown).toBeGreaterThan(150)
    expect(tally.onPath).toBeGreaterThan(150)
    expect(tally.offPath).toBeGreaterThan(500)
    expect(tally.hops).toBeGreaterThan(100)
  })
})

describe('Forest-Looks-The-Same: an unjudged path flickers until judged', () => {
  it('changes the brightness of every unjudged line from step to step, within the flicker\'s range, and holds it steady once judged', () => {
    const rand = mulberry32(0xf11c4e)
    let flickered = 0
    let judged = 0
    for (let trial = 0; trial < 60; trial++) {
      const t0 = 50_000
      const scene = randomScene(rand, t0)
      const pending = scene.links.filter(l => l.metaphor?.stream === 'pending')
      if (pending.length === 0) continue
      const build = (links: GraphLink[], time: number, flicker: ReadonlyMap<string, number>) =>
        buildFrame({
          nodes: scene.nodes, links, layout: scene.layout, time, forest: scene.info, flicker,
          filters: { hiddenRarities: new Set(), hiddenRelations: new Set(), reach: null }, camera: createCamera({ z: 900, ...VIEW }),
        })
      const lineOf = (f: Frame, link: GraphLink, links: GraphLink[]) => f.edges.find(e => links[e.link] === link)

      // Two seconds of stream steps, as the renderer takes them.
      let spells: ReadonlyMap<string, FlickerSpell> = new Map()
      const seen = new Map<GraphLink, Set<number>>(pending.map(l => [l, new Set()]))
      for (let time = t0; time < t0 + 2000; time += STREAM_TICK_MS) {
        spells = stepFlicker(scene.links, spells, time, rand).spells
        const flicker = new Map([...spells].map(([k, s]) => [k, s.alpha]))
        const frame = build(scene.links, time, flicker)
        for (const link of pending) {
          const e = lineOf(frame, link, scene.links)!
          expect(e.flicker).toBeGreaterThanOrEqual(FLICKER_ALPHA.min)
          expect(e.flicker).toBeLessThanOrEqual(FLICKER_ALPHA.max)
          seen.get(link)!.add(e.flicker!)
        }
      }
      for (const levels of seen.values()) {
        expect(levels.size).toBeGreaterThan(3)
        flickered++
      }

      // Judged (kept): the same lines, same places, hold one brightness at every step.
      const kept = scene.links.map(l => (l.metaphor?.stream === 'pending' ? { ...l, metaphor: { ...l.metaphor, stream: 'kept' as const } } : l))
      const keptLines = kept.filter((l, i) => scene.links[i].metaphor?.stream === 'pending')
      const steady = new Map<GraphLink, Set<number>>(keptLines.map(l => [l, new Set()]))
      spells = new Map()
      for (let time = t0; time < t0 + 1000; time += STREAM_TICK_MS) {
        spells = stepFlicker(kept, spells, time, rand).spells
        expect([...spells.keys()].some(k => keptLines.some(l => flickerKey(l) === k))).toBe(false)
        const frame = build(kept, time, new Map([...spells].map(([k, s]) => [k, s.alpha])))
        for (const link of keptLines) {
          const e = lineOf(frame, link, kept)!
          expect(e.flicker).toBeUndefined()
          steady.get(link)!.add(e.opacity)
        }
      }
      for (const levels of steady.values()) {
        expect(levels.size).toBe(1)
        judged++
      }
    }
    expect(flickered).toBeGreaterThan(40)
    expect(judged).toBe(flickered)
  })
})
