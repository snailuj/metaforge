import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import type { DrawNode, Frame, LabelBox, NodeKind } from './frame'
import { placeLabels, type MeasureText } from './labels'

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
      kind, label: word(), lit, ghost: !central && !forest && rand() < 0.1,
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
