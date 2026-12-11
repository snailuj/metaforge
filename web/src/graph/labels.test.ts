import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import type { DrawEdge, DrawNode, Frame, LabelBox, NodeKind } from './frame'
import { GROUND, LABEL_GAP, placeLabels, SELECT_RING, type MeasureText } from './labels'

const KINDS: NodeKind[] = ['common', 'unusual', 'rare', 'forest-endpoint', 'forest-hop']
const PILLS = new Set<NodeKind>(['central', 'forest-source', 'forest-endpoint'])

/** Roughly what a 15px serif gives: wider for the bold pill fonts. */
const measure: MeasureText = (text, kind) => text.length * (PILLS.has(kind) ? 8 : 7)

function node(over: Partial<DrawNode> & { id: string }): DrawNode {
  return {
    index: 0, x: 0, y: 0, depth: 100, radius: 3, kind: 'common', label: over.id, colour: '#8bb89a',
    opacity: 0.9, lit: false, ghost: false, selected: false, pressed: false, pending: false, fading: false,
    labelOpacity: 1, labelBox: null, ...over,
  }
}

const frameOf = (nodes: DrawNode[]): Frame => ({ time: 0, nodes: [...nodes].sort((p, q) => q.depth - p.depth), edges: [], glow: 'full' })

/** A random frame: one central word, some lit forest words, some ghosts, the rest plain, all within `w` x `h`. */
function randomFrame(seed: number, count: number, w: number, h: number): Frame {
  const rand = mulberry32(seed)
  const nodes: DrawNode[] = []
  const word = () => 'abcdefghijklmnopqrstuvwxyz'.slice(0, 2 + Math.floor(rand() * 12))
  for (let i = 0; i < count; i++) {
    const central = i === 0
    const kind: NodeKind = central ? (rand() < 0.5 ? 'central' : 'forest-source') : KINDS[Math.floor(rand() * KINDS.length)]
    const forest = kind.startsWith('forest')
    const lit = !central && forest && rand() < 0.3
    nodes.push(node({
      id: `w${i}`, index: i, x: rand() * w, y: rand() * h, depth: 10 + rand() * 500, radius: 1 + rand() * 6,
      // A ghost on a lit path never comes from the frame, but the rule must hold for it too.
      kind, label: word(), lit, ghost: !central && (forest ? lit && rand() < 0.1 : rand() < 0.1),
      mark: kind === 'forest-endpoint' && rand() < 0.4 ? '✦' : undefined,
    }))
  }
  return frameOf(nodes)
}

const overlaps = (a: LabelBox, b: LabelBox) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
/** Closer than LABEL_GAP on both axes: drawn labels must keep at least that much space between them. */
const tooClose = (a: LabelBox, b: LabelBox) =>
  a.x < b.x + b.w + LABEL_GAP && b.x < a.x + a.w + LABEL_GAP && a.y < b.y + b.h + LABEL_GAP && b.y < a.y + a.h + LABEL_GAP

function crowdedPairs(boxes: LabelBox[]): number {
  let pairs = 0
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (tooClose(boxes[i], boxes[j])) pairs++
  return pairs
}

const isCentreKind = (n: DrawNode) => n.kind === 'central' || n.kind === 'forest-source'
/** The ranking the rule states: centre, lit endpoints, other lit words, selected, hovered, the rest; nearer first; a NaN depth last. */
function rankOf(n: DrawNode, hoverId: string | null): [number, number] {
  const tier = isCentreKind(n) ? 0 : n.lit && n.kind === 'forest-endpoint' ? 1 : n.lit ? 2 : n.selected ? 3 : n.id === hoverId ? 4 : 5
  return [tier, Number.isNaN(n.depth) ? Infinity : n.depth]
}
/** The frame's words in rank order; ties keep frame order. */
function ranked(nodes: readonly DrawNode[], hoverId: string | null): DrawNode[] {
  return [...nodes].sort((p, q) => {
    const [a, b] = [rankOf(p, hoverId), rankOf(q, hoverId)]
    return a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)
  })
}

function overlappingPairs(boxes: LabelBox[]): number {
  let pairs = 0
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (overlaps(boxes[i], boxes[j])) pairs++
  return pairs
}

/** Every label drawn as a plain box centred on its word, with no avoidance at all. */
const naiveBoxes = (frame: Frame) => frame.nodes.map(n => ({ x: n.x - measure(n.label, n.kind) / 2, y: n.y - 9, w: measure(n.label, n.kind), h: 18 }))

describe('Labels-Never-Overlap: no two drawn label boxes overlap, and the central word and lit-path labels are always drawn', () => {
  it('holds over many random frames, crowded and sparse', () => {
    let naiveClashes = 0
    let crowdedFrames = 0
    let drawn = 0
    let gaveWay = 0
    let musts = 0
    for (let seed = 1; seed <= 300; seed++) {
      const crowded = seed % 3 === 0
      const frame = crowded ? randomFrame(seed, 60 + (seed % 140), 320, 320) : randomFrame(seed, 5 + (seed % 60), 1200, 800)
      const naive = overlappingPairs(naiveBoxes(frame))
      naiveClashes += naive
      if (crowded) {
        // The baseline: without avoidance these labels would collide.
        expect(naive).toBeGreaterThan(0)
        crowdedFrames++
      }

      placeLabels(frame, measure)

      const boxes = frame.nodes.flatMap(n => (n.labelBox ? [n.labelBox] : []))
      expect(crowdedPairs(boxes)).toBe(0)
      for (const b of boxes) expect(b.w > 0 && b.h > 0).toBe(true)
      // No viewport, and every frame far smaller than the slide's reach, so lit labels always find room.
      for (const n of frame.nodes) {
        if (n.kind === 'central' || n.kind === 'forest-source' || n.lit) {
          expect(n.labelBox, `${n.id} (${n.kind}${n.lit ? ', lit' : ''}) must be drawn`).not.toBeNull()
          musts++
        }
        if (n.labelBox) drawn++
        else if (!n.ghost) gaveWay++
      }
    }
    expect(crowdedFrames).toBe(100)
    expect(naiveClashes).toBeGreaterThan(10000)
    expect(musts).toBeGreaterThan(1000)
    expect(drawn).toBeGreaterThan(3000)
    expect(gaveWay).toBeGreaterThan(3000)
  })

  it('keeps lit labels apart even when they all sit on one spot', () => {
    const nodes = [node({ id: 'centre', kind: 'central', x: 200, y: 200, depth: 50 })]
    for (let i = 0; i < 12; i++) nodes.push(node({ id: `lit${i}`, kind: i % 2 ? 'forest-endpoint' : 'forest-hop', x: 200, y: 200, depth: 60 + i, lit: true }))
    const frame = frameOf(nodes)
    expect(overlappingPairs(naiveBoxes(frame))).toBeGreaterThan(50)
    placeLabels(frame, measure)
    const boxes = frame.nodes.map(n => n.labelBox!)
    expect(boxes.every(b => b !== null)).toBe(true)
    expect(crowdedPairs(boxes)).toBe(0)
  })

  it('slides a label that cannot take its spot to the nearer clear side, up or down', () => {
    const viewport = { width: 390, height: 700 }
    for (const [offset, way] of [[-10, 'up'], [10, 'down']] as const) {
      const centre = node({ id: 'centre', kind: 'central', label: 'centre', x: 200, y: 300, depth: 50 })
      const lit = node({ id: 'lit', kind: 'forest-endpoint', label: 'endpoint', x: 200, y: 300 + offset, depth: 60, lit: true })
      for (const v of [viewport, null]) {
        const frame = frameOf([centre, lit])
        placeLabels(frame, measure, null, { viewport: v })
        const [c, l] = [centre.labelBox!, lit.labelBox!]
        expect(l).not.toBeNull()
        expect(l.x).toBeCloseTo(lit.x - l.w / 2)
        if (way === 'up') expect(c.y - (l.y + l.h)).toBeCloseTo(LABEL_GAP, 1)
        else expect(l.y - (c.y + c.h)).toBeCloseTo(LABEL_GAP, 1)
      }
    }
  })
})

describe('Labels-Never-Overlap: where labels crowd, the central word wins, then the lit path, then the selected word, then nearer words', () => {
  // Every word sits on one spot with a label of one size, so all compete for
  // the same few places and the ones drawn must be exactly the top of the ranking.
  const rank = (n: DrawNode) => [n.kind === 'central' ? 0 : n.lit ? 1 : n.selected ? 2 : 3, n.depth]
  const byRank = (p: DrawNode, q: DrawNode) => {
    const [a, b] = [rank(p), rank(q)]
    return a[0] - b[0] || a[1] - b[1]
  }

  it('draws exactly the highest-ranked labels in a pile, whatever the frame order', () => {
    const rand = mulberry32(0x9a11)
    let checked = 0
    for (let trial = 0; trial < 200; trial++) {
      const count = 6 + Math.floor(rand() * 30)
      const nodes: DrawNode[] = []
      for (let i = 0; i < count; i++) {
        nodes.push(node({
          id: `p${i}`, x: 300, y: 300, depth: 20 + rand() * 400, label: 'pilepile',
          kind: i === 0 && rand() < 0.5 ? 'central' : 'common',
          lit: i > 0 && rand() < 0.05,
          selected: i > 0 && rand() < 0.08,
        }))
      }
      // Shuffle: the order the frame lists them in must not matter.
      for (let i = nodes.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1))
        ;[nodes[i], nodes[j]] = [nodes[j], nodes[i]]
      }
      const frame: Frame = { time: 0, nodes, edges: [], glow: 'off' }
      placeLabels(frame, measure)

      const drawn = nodes.filter(n => n.labelBox).map(n => n.id).sort()
      expect(drawn.length).toBeGreaterThan(0)
      expect(drawn.length).toBeLessThan(count)
      const want = [...nodes].sort(byRank).slice(0, drawn.length).map(n => n.id).sort()
      expect(drawn).toEqual(want)
      checked++
    }
    expect(checked).toBe(200)
  })

  it('ranks a word with no depth (NaN) after every word that has one, the same every time', () => {
    const rand = mulberry32(0x7a11)
    for (let trial = 0; trial < 100; trial++) {
      const nodes: DrawNode[] = []
      for (let i = 0; i < 16; i++) nodes.push(node({ id: `n${i}`, x: 300, y: 300, label: 'pilepile', depth: rand() < 0.4 ? Number.NaN : 20 + rand() * 400 }))
      const frame: Frame = { time: 0, nodes, edges: [], glow: 'off' }
      placeLabels(frame, measure)
      const drawn = nodes.filter(n => n.labelBox).map(n => n.id).sort()
      expect(drawn.length).toBeGreaterThan(0)
      expect(drawn).toEqual(ranked(nodes, null).slice(0, drawn.length).map(n => n.id).sort())
    }
  })
})

describe('Labels-Never-Overlap: a ghost shows its label only while hovered, and a hovered word outranks plain words', () => {
  it('labels a ghost only when the pointer is on it', () => {
    const nodes: DrawNode[] = []
    for (let i = 0; i < 10; i++) nodes.push(node({ id: `g${i}`, x: 100 + 150 * i, y: 100, ghost: i % 2 === 0, labelOpacity: 0.3 }))
    const frame = frameOf(nodes)
    placeLabels(frame, measure)
    const labelled = () => frame.nodes.filter(n => n.labelBox).map(n => n.id).sort()
    expect(labelled()).toEqual(['g1', 'g3', 'g5', 'g7', 'g9'])

    placeLabels(frame, measure, 'g4')
    expect(labelled()).toEqual(['g1', 'g3', 'g4', 'g5', 'g7', 'g9'])

    // A plain word is labelled whether hovered or not.
    placeLabels(frame, measure, 'g3')
    expect(labelled()).toEqual(['g1', 'g3', 'g5', 'g7', 'g9'])
  })

  it('draws a hovered word ahead of nearer words, but behind the selected one', () => {
    const rand = mulberry32(0x40e2)
    for (let trial = 0; trial < 100; trial++) {
      const nodes: DrawNode[] = []
      for (let i = 0; i < 12; i++) nodes.push(node({ id: `p${i}`, x: 300, y: 300, depth: 20 + rand() * 400, label: 'pilepile', ghost: rand() < 0.3 }))
      const far = [...nodes].sort((p, q) => q.depth - p.depth)
      far[0].selected = true
      far[0].ghost = false
      const hovered = far[1]
      const frame = frameOf(nodes)
      placeLabels(frame, measure, hovered.id)
      const drawn = frame.nodes.filter(n => n.labelBox)
      expect(drawn.length).toBeGreaterThanOrEqual(2)
      expect(far[0].labelBox).not.toBeNull()
      expect(hovered.labelBox).not.toBeNull()
      const others = drawn.filter(n => n !== far[0] && n !== hovered)
      const nearestPlain = nodes.filter(n => !n.ghost && n !== far[0] && n !== hovered).sort((p, q) => p.depth - q.depth)
      expect(others.map(n => n.id).sort()).toEqual(nearestPlain.slice(0, others.length).map(n => n.id).sort())
    }
  })
})

describe('Labels-Never-Overlap: given the viewport, a label is kept on screen or gives way', () => {
  const viewport = { width: 390, height: 700 }
  const EDGE = 4
  const inside = (b: LabelBox) => b.x >= EDGE && b.y >= EDGE && b.x + b.w <= viewport.width - EDGE && b.y + b.h <= viewport.height - EDGE

  it('keeps every drawn label inside the viewport, the central word and lit path included', () => {
    let drawn = 0
    let wouldSpill = 0
    for (let seed = 1; seed <= 150; seed++) {
      const frame = randomFrame(seed, 10 + (seed % 70), viewport.width + 200, viewport.height + 200)
      for (const n of frame.nodes) { n.x -= 100; n.y -= 100 }
      for (const b of naiveBoxes(frame)) if (!inside(b)) wouldSpill++
      placeLabels(frame, measure, null, { viewport })
      expect(overlappingPairs(frame.nodes.flatMap(n => (n.labelBox ? [n.labelBox] : [])))).toBe(0)
      expect(crowdedPairs(frame.nodes.flatMap(n => (n.labelBox ? [n.labelBox] : [])))).toBe(0)
      for (const n of frame.nodes) {
        if (isCentreKind(n)) expect(n.labelBox, 'the central word is always drawn').not.toBeNull()
        if (!n.labelBox) continue
        expect(inside(n.labelBox), `${n.id} at ${n.x}, ${n.y}`).toBe(true)
        drawn++
      }
    }
    expect(wouldSpill).toBeGreaterThan(1000)
    expect(drawn).toBeGreaterThan(1000)
  })

  it('moves a label to the side of its word that fits, and slides a pill in from the edge', () => {
    const word = node({ id: 'edgeword', label: 'longerword', x: viewport.width - 10, y: 300 })
    const pill = node({ id: 'endpoint', kind: 'forest-endpoint', label: 'faraway', x: 8, y: 500 })
    const off = node({ id: 'offscreen', x: -60, y: 200 })
    const centre = node({ id: 'centre', kind: 'central', label: 'centre', x: -80, y: 100 })
    const frame = frameOf([word, pill, off, centre])
    placeLabels(frame, measure, null, { viewport })
    expect(word.labelBox).not.toBeNull()
    expect(word.labelBox!.x + word.labelBox!.w).toBeLessThan(word.x)
    expect(pill.labelBox).not.toBeNull()
    expect(inside(pill.labelBox!)).toBe(true)
    expect(pill.labelBox!.x).toBeLessThanOrEqual(pill.x)
    expect(off.labelBox).toBeNull()
    // The central word is always drawn: off screen, its pill waits at the edge.
    expect(centre.labelBox).not.toBeNull()
    expect(inside(centre.labelBox!)).toBe(true)
  })

  it('gives no label to a word far off screen, and never hangs on one', () => {
    // At 2^53 and beyond, adding 1 to a number changes nothing, so a grid walk over such a box would never end.
    for (const far of [1e9, 1e18, -1e18]) {
      const plain = node({ id: 'plain', x: far, y: 100 })
      const lit = node({ id: 'lit', kind: 'forest-hop', x: 100, y: far, lit: true })
      const centre = node({ id: 'centre', kind: 'central', label: 'centre', x: far, y: far })
      for (const v of [viewport, null]) {
        const frame = frameOf([plain, lit, centre])
        placeLabels(frame, measure, null, { viewport: v })
        expect(plain.labelBox, `${far} ${v ? 'viewport' : 'none'}`).toBeNull()
        expect(lit.labelBox, `${far} ${v ? 'viewport' : 'none'}`).toBeNull()
        // With a viewport the central pill waits at its edge; without one there is no edge to wait at.
        if (v) expect(inside(centre.labelBox!)).toBe(true)
        else expect(centre.labelBox).toBeNull()
      }
    }
  })
})

describe('Labels-Never-Overlap: in a pile-up with no free space on screen, the central label stays, and lit labels give way hops first, then farther first', () => {
  const viewport = { width: 390, height: 260 }
  const EDGE = 4
  const inside = (b: LabelBox) => b.x >= EDGE && b.y >= EDGE && b.x + b.w <= viewport.width - EDGE && b.y + b.h <= viewport.height - EDGE

  function pile(seed: number, count: number): Frame {
    const rand = mulberry32(seed)
    const nodes: DrawNode[] = [node({ id: 'centre', kind: 'central', label: 'centre', x: 195, y: 130, depth: rand() * 300 })]
    for (let i = 1; i < count; i++) {
      const endpoint = rand() < 0.5
      nodes.push(node({
        id: `p${i}`, x: 195 + (rand() - 0.5) * 6, y: 130 + (rand() - 0.5) * 6, depth: rand() * 300,
        label: 'abcdefghijkl'.slice(0, 3 + Math.floor(rand() * 9)),
        kind: endpoint ? 'forest-endpoint' : 'forest-hop', lit: rand() < 0.8,
        mark: endpoint && rand() < 0.3 ? '✦' : undefined,
      }))
    }
    return frameOf(nodes)
  }

  it('keeps every label on screen and apart, always draws the central word, and lets lit labels give way only in rank order', () => {
    let litGaveWay = 0
    let litDrawn = 0
    for (const count of [10, 40, 100]) {
      for (let seed = 1; seed <= 6; seed++) {
        const frame = pile(seed * 101 + count, count)
        placeLabels(frame, measure, null, { viewport })
        const boxes = frame.nodes.flatMap(n => (n.labelBox ? [n.labelBox] : []))
        expect(crowdedPairs(boxes)).toBe(0)
        for (const b of boxes) expect(inside(b)).toBe(true)
        const centre = frame.nodes.find(isCentreKind)!
        expect(centre.labelBox).not.toBeNull()
        for (const n of frame.nodes) if (n.lit) n.labelBox ? litDrawn++ : litGaveWay++

        // A label's fate never depends on a word ranked below it: place the top k alone and they land the same.
        const order = ranked(frame.nodes, null)
        const full = new Map(frame.nodes.map(n => [n.id, n.labelBox]))
        for (let k = 1; k < order.length; k++) {
          const top = new Set(order.slice(0, k).map(n => n.id))
          const sub = frameOf(frame.nodes.filter(n => top.has(n.id)).map(n => ({ ...n, labelBox: null })))
          placeLabels(sub, measure, null, { viewport })
          for (const n of sub.nodes) expect(n.labelBox, `${count}/${seed}: ${n.id} with the top ${k}`).toEqual(full.get(n.id))
        }
      }
    }
    expect(litGaveWay).toBeGreaterThan(50)
    expect(litDrawn).toBeGreaterThan(50)
  })
})

describe('Labels-Never-Overlap: the cost of placing a label does not grow with the word count', () => {
  /** Box comparisons per word, at a fixed density: the area grows with the count. */
  function perWord(count: number, pile: boolean): number {
    const side = Math.sqrt(count) * 40
    const frame = randomFrame(count, count, side, side)
    if (pile) for (const n of frame.nodes) { n.x = 200; n.y = 200; n.lit = false }
    const stats = { comparisons: 0 }
    placeLabels(frame, measure, null, { stats })
    expect(frame.nodes.some(n => n.labelBox)).toBe(true)
    expect(frame.nodes.some(n => !n.labelBox && !n.ghost)).toBe(true)
    return stats.comparisons / count
  }

  it('stays flat from 500 to 8,000 words when every word is lit and piled, slides counted, with a viewport or without', () => {
    for (const viewport of [{ width: 390, height: 700 }, null]) {
      const perLit = (count: number) => {
        const frame = randomFrame(count, count, 100, 100)
        for (const n of frame.nodes) { n.x = 200; n.y = 300; n.lit = true }
        const stats = { comparisons: 0 }
        placeLabels(frame, measure, null, { viewport, stats })
        // On a screen the pile overflows, so some labels give way; without one the slide's reach decides.
        if (viewport) expect(frame.nodes.some(n => !n.labelBox)).toBe(true)
        return stats.comparisons / count
      }
      const small = perLit(500)
      const large = perLit(8000)
      expect(small).toBeGreaterThan(0)
      expect(large / small, viewport ? 'viewport' : 'none').toBeLessThan(2)
    }
  })

  it('stays flat from 500 to 8,000 words, spread out or piled on one spot', () => {
    for (const pile of [false, true]) {
      const small = perWord(500, pile)
      const large = perWord(8000, pile)
      expect(small).toBeGreaterThan(0)
      // Pair by pair, 16 times the words would cost about 16 times as much per word.
      expect(large / small).toBeLessThan(2)
      expect(large).toBeLessThan(100)
    }
  })
})

describe('Labels-Never-Overlap: a selected word\'s box holds its selection ring, so the ring never crosses another label', () => {
  it('grows the box by the ring on every side and keeps it on the same spot', () => {
    for (const kind of ['common', 'forest-hop', 'forest-endpoint', 'central'] as NodeKind[]) {
      const plain = node({ id: 'plain', kind, label: 'selectme', x: 300, y: 300 })
      const chosen = node({ id: 'chosen', kind, label: 'selectme', x: 300, y: 300, selected: true })
      placeLabels(frameOf([plain]), measure)
      placeLabels(frameOf([chosen]), measure)
      const [p, c] = [plain.labelBox!, chosen.labelBox!]
      expect(SELECT_RING).toBeGreaterThan(0)
      expect(c.w).toBeCloseTo(p.w + 2 * SELECT_RING)
      expect(c.h).toBeCloseTo(p.h + 2 * SELECT_RING)
      expect(c.x + c.w / 2).toBeCloseTo(p.x + p.w / 2 + (kind === 'common' || kind === 'forest-hop' ? SELECT_RING : 0))
      expect(c.y + c.h / 2).toBeCloseTo(p.y + p.h / 2)
    }
  })
})

// --- Grounds: the shared qualities written along a lit forest line ---

function groundEdge(over: Partial<DrawEdge> = {}): DrawEdge {
  return {
    a: -1, b: -1, link: 0, x1: 0, y1: 0, x2: 0, y2: 0, colour: '#e8fbff', opacity: 0.6, width: 2.4,
    label: ['heat'], lit: true, arrow: 0, particles: 4, particleSpeed: 0.00027, groundAt: { x: 300, y: 300, depth: 100 }, ...over,
  }
}

const GROUND_WORDS = ['slow', 'burns', 'through', 'cold', 'iron', 'and', 'stays', 'viable', 'for', 'centuries']
/** A random ground: one to six words, so some fit a row and some must wrap. */
function randomGround(rand: () => number): string {
  const n = 1 + Math.floor(rand() * 6)
  return Array.from({ length: n }, () => GROUND_WORDS[Math.floor(rand() * GROUND_WORDS.length)]).join(' ')
}

/** A random frame as randomFrame gives, plus lines: some lit with grounds, some lit without, some unlit. */
function frameWithGrounds(seed: number, words: number, lines: number, w: number, h: number): Frame {
  const frame = randomFrame(seed, words, w, h)
  const rand = mulberry32(seed * 7919)
  for (let i = 0; i < lines; i++) {
    const lit = rand() < 0.7
    const grounds = rand() < 0.9 ? Array.from({ length: 1 + Math.floor(rand() * 3) }, () => randomGround(rand)) : []
    const anchor = { x: rand() * w, y: rand() * h, depth: 10 + rand() * 500 }
    frame.edges.push(groundEdge({ link: i, lit, label: grounds, groundAt: lit && grounds.length ? anchor : null }))
  }
  return frame
}

const drawnBoxes = (frame: Frame) => [
  ...frame.nodes.flatMap(n => (n.labelBox ? [n.labelBox] : [])),
  ...frame.edges.flatMap(e => (e.labelBox ? [e.labelBox] : [])),
]

describe('Forest-Looks-The-Same: a lit line shows its grounds, each on its own row, clear of every other label', () => {
  it('draws the grounds of every lit line, and of no other, with no two labels closer than the gap', () => {
    let grounds = 0
    let wrapped = 0
    for (let seed = 1; seed <= 200; seed++) {
      const crowded = seed % 3 === 0
      const frame = crowded ? frameWithGrounds(seed, 40, 20, 360, 360) : frameWithGrounds(seed, 5 + (seed % 40), 1 + (seed % 12), 1200, 800)
      placeLabels(frame, measure)
      expect(crowdedPairs(drawnBoxes(frame))).toBe(0)
      for (const e of frame.edges) {
        const shows = e.lit && !!e.groundAt && (e.label?.length ?? 0) > 0
        // No viewport, and every frame far smaller than the slide's reach, so lit grounds always find room.
        expect(!!e.labelBox, `line ${e.link} of seed ${seed}`).toBe(shows)
        if (!shows) {
          expect(e.labelRows ?? null).toBeNull()
          continue
        }
        const rows = e.labelRows!
        // Wrapping only breaks between words: each ground reads the same, row after row.
        let r = 0
        for (const ground of e.label!) {
          const words = ground.split(' ')
          const taken: string[] = []
          while (taken.length < words.length) taken.push(...rows[r++].split(' '))
          expect(taken).toEqual(words)
        }
        expect(r).toBe(rows.length)
        for (const row of rows) {
          const width = measure(row, 'ground')
          if (row.includes(' ')) expect(width).toBeLessThanOrEqual(GROUND.maxWidth)
          expect(e.labelBox!.w).toBeGreaterThanOrEqual(width + 2 * GROUND.padX + GROUND.bar)
        }
        expect(e.labelBox!.h).toBeCloseTo(rows.length * GROUND.row + GROUND.padTop + GROUND.padBottom, 6)
        if (rows.length > e.label!.length) wrapped++
        grounds++
      }
    }
    expect(grounds).toBeGreaterThan(500)
    expect(wrapped).toBeGreaterThan(50)
  })

  it('hangs the grounds below their anchor, centred on it, where the old renderer hung them', () => {
    const e = groundEdge({ label: ['heat', 'slow burn'] })
    const frame: Frame = { time: 0, nodes: [], edges: [e], glow: 'full' }
    placeLabels(frame, measure, null, { viewport: { width: 800, height: 600 } })
    const b = e.labelBox!
    expect(b.x + b.w / 2).toBeCloseTo(300, 6)
    expect(b.y).toBeCloseTo(300 + b.h / 2, 6)
    expect(e.labelRows).toEqual(['heat', 'slow burn'])
  })

  it('ranks grounds after lit words and before the selected, hovered and plain words', () => {
    const viewport = { width: 800, height: 600 }
    for (const rival of ['lit', 'selected', 'hovered', 'plain'] as const) {
      const hoverId = rival === 'hovered' ? 'rival' : null
      const make = () => ({
        word: node({
          id: 'rival', kind: rival === 'lit' ? 'forest-hop' : 'common', label: 'rivalrivalrival', x: 300, y: 320, depth: 5, radius: 1,
          lit: rival === 'lit', selected: rival === 'selected',
        }),
        line: groundEdge({ label: ['groundgroundground'], groundAt: { x: 300, y: 300, depth: 100 } }),
      })
      // Alone, each takes its first spot, and those two spots clash: the baseline for the contest.
      const alone = make()
      placeLabels({ time: 0, nodes: [alone.word], edges: [], glow: 'full' }, measure, hoverId, { viewport })
      placeLabels({ time: 0, nodes: [], edges: [alone.line], glow: 'full' }, measure, hoverId, { viewport })
      expect(crowdedPairs([alone.word.labelBox!, alone.line.labelBox!]), rival).toBe(1)

      const both = make()
      placeLabels({ time: 0, nodes: [both.word], edges: [both.line], glow: 'full' }, measure, hoverId, { viewport })
      // The higher ranked keeps its first spot; the other moves or gives way.
      const [winner, loser] = rival === 'lit' ? ['word', 'line'] as const : ['line', 'word'] as const
      expect(both[winner].labelBox, `${rival}: ${winner} keeps its spot`).toEqual(alone[winner].labelBox)
      expect(both[loser].labelBox, `${rival}: ${loser} moves`).not.toEqual(alone[loser].labelBox)
      expect(crowdedPairs(drawnBoxes({ time: 0, nodes: [both.word], edges: [both.line], glow: 'full' }))).toBe(0)
    }
  })

  it('gives way when its anchor is off screen, and keeps every drawn box on screen', () => {
    const viewport = { width: 800, height: 600 }
    const off = groundEdge({ groundAt: { x: -200, y: 300, depth: 100 } })
    const on = groundEdge({ link: 1, groundAt: { x: 790, y: 590, depth: 100 }, label: ['near the corner'] })
    const frame: Frame = { time: 0, nodes: [], edges: [off, on], glow: 'full' }
    placeLabels(frame, measure, null, { viewport })
    expect(off.labelBox).toBeNull()
    const b = on.labelBox!
    expect(b.x >= 0 && b.y >= 0 && b.x + b.w <= 800 && b.y + b.h <= 600).toBe(true)
  })
})
