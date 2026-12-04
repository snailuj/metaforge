import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import type { DrawNode, Frame, LabelBox, NodeKind } from './frame'
import { placeLabels, SELECT_RING, type MeasureText } from './labels'

const KINDS: NodeKind[] = ['common', 'unusual', 'rare', 'forest-endpoint', 'forest-hop']
const PILLS = new Set<NodeKind>(['central', 'forest-source', 'forest-endpoint'])

/** Roughly what a 15px serif gives: wider for the bold pill fonts. */
const measure: MeasureText = (text, kind) => text.length * (PILLS.has(kind) ? 8 : 7)

function node(over: Partial<DrawNode> & { id: string }): DrawNode {
  return {
    index: 0, x: 0, y: 0, depth: 100, radius: 3, kind: 'common', label: over.id, colour: '#8bb89a',
    opacity: 0.9, lit: false, ghost: false, selected: false, pending: false, fading: false,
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
      expect(overlappingPairs(boxes)).toBe(0)
      for (const b of boxes) expect(b.w > 0 && b.h > 0).toBe(true)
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
    expect(overlappingPairs(boxes)).toBe(0)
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

  it('keeps every label that may give way inside the viewport', () => {
    let drawn = 0
    let wouldSpill = 0
    for (let seed = 1; seed <= 150; seed++) {
      const frame = randomFrame(seed, 10 + (seed % 70), viewport.width + 200, viewport.height + 200)
      for (const n of frame.nodes) { n.x -= 100; n.y -= 100 }
      for (const b of naiveBoxes(frame)) if (!inside(b)) wouldSpill++
      placeLabels(frame, measure, null, { viewport })
      expect(overlappingPairs(frame.nodes.flatMap(n => (n.labelBox ? [n.labelBox] : [])))).toBe(0)
      for (const n of frame.nodes) {
        if (!n.labelBox || n.kind === 'central' || n.kind === 'forest-source' || n.lit) continue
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
    // The central word is always drawn, on screen or not.
    expect(centre.labelBox).not.toBeNull()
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
