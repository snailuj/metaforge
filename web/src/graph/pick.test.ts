import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import type { DrawEdge, DrawNode, Frame, LabelBox } from './frame'
import { pick, pickEdge, pickDevicePixel, devicePixelToCss } from './pick'

const W = 800
const H = 600
const RATIOS = [1, 2, 3, 3.5]

function word(id: string, over: Partial<DrawNode> = {}): DrawNode {
  return {
    id, index: 0, x: 100, y: 100, depth: 50, radius: 10, kind: 'common', label: id, colour: '#fff', opacity: 1,
    lit: false, ghost: false, selected: false, pending: false, fading: false, labelOpacity: 1, labelBox: null,
    ...over,
  }
}
const frameOf = (nodes: DrawNode[]): Frame => ({ time: 0, nodes, edges: [], glow: 'off' })

/** A random frame, far to near as buildFrame leaves it. About half the words carry a label box. */
function randomFrame(seed: number, count: number): Frame {
  const rand = mulberry32(seed)
  const between = (lo: number, hi: number) => lo + (hi - lo) * rand()
  const nodes: DrawNode[] = []
  for (let i = 0; i < count; i++) {
    const x = between(0, W)
    const y = between(0, H)
    const radius = between(1.5, 28)
    const labelBox: LabelBox | null = rand() < 0.5
      ? { x: x + radius + between(0, 6), y: y - between(4, 10), w: between(20, 90), h: between(10, 18) }
      : null
    nodes.push(word(`w${i}`, { index: i, x, y, radius, depth: between(5, 400), labelBox }))
  }
  nodes.sort((p, q) => q.depth - p.depth)
  return frameOf(nodes)
}

const insideCircle = (n: DrawNode, x: number, y: number) => (x - n.x) ** 2 + (y - n.y) ** 2 <= n.radius ** 2
const insideBox = (b: LabelBox, x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h
const inside = (n: DrawNode, x: number, y: number) => insideCircle(n, x, y) || (n.labelBox !== null && insideBox(n.labelBox, x, y))

/**
 * The words that hold the point, in the order they win; the independent oracle. Labels are
 * painted over every circle, so words whose label holds the point come first, nearest first,
 * then words whose circle holds it, nearest first.
 */
function holders(frame: Frame, x: number, y: number): DrawNode[] {
  const byDepth = (p: DrawNode, q: DrawNode) => p.depth - q.depth
  const labelled = frame.nodes.filter(n => n.labelBox !== null && insideBox(n.labelBox, x, y)).sort(byDepth)
  const circled = frame.nodes.filter(n => !labelled.includes(n) && insideCircle(n, x, y)).sort(byDepth)
  return [...labelled, ...circled]
}

describe('Pick-Matches-The-Picture: a point inside any drawn label box picks that label word, over any circle; otherwise the nearest circle wins; at every pixel ratio', () => {
  it('picks a word from any point inside its circle and from its centre', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 12 })])
    expect(pick(f, 200, 150)?.id).toBe('a')
    expect(pick(f, 200 + 11.9, 150)?.id).toBe('a')
    expect(pick(f, 200, 150 - 11.9)?.id).toBe('a')
  })

  it('counts the edge of a circle and of a label box as inside, and a hair beyond as outside', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 10, labelBox: { x: 230, y: 140, w: 40, h: 12 } })])
    expect(pick(f, 210, 150)?.id).toBe('a')
    expect(pick(f, 210.001, 150)).toBeNull()
    expect(pick(f, 230, 140)?.id).toBe('a')
    expect(pick(f, 270, 152)?.id).toBe('a')
    expect(pick(f, 270.001, 152)).toBeNull()
    expect(pick(f, 250, 139.999)).toBeNull()
  })

  it('picks the word from its label box, which lies clear of the circle', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 10, labelBox: { x: 215, y: 143, w: 50, h: 14 } })])
    expect(pick(f, 240, 150)?.id).toBe('a')
  })

  it('does not hit a hidden label: no box, no hit there', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 10, labelBox: null })])
    expect(pick(f, 240, 150)).toBeNull()
  })

  it('does not hit a box that is empty or upside down', () => {
    const f = frameOf([
      word('flat', { x: 50, y: 50, radius: 1, labelBox: { x: 100, y: 100, w: 0, h: 0 } }),
      word('neg', { x: 50, y: 300, radius: 1, labelBox: { x: 100, y: 300, w: -20, h: 10 } }),
    ])
    expect(pick(f, 100, 100)).toBeNull()
    expect(pick(f, 90, 305)).toBeNull()
  })

  it('does not hit a word of zero radius or a point that is not a number', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 0 })])
    expect(pick(f, 200, 150)).toBeNull()
    expect(pick(frameOf([word('b')]), NaN, 100)).toBeNull()
    expect(pick(frameOf([word('b')]), 100, Infinity)).toBeNull()
  })

  it('returns null for an empty frame', () => {
    expect(pick(frameOf([]), 10, 10)).toBeNull()
  })

  it('the nearest word wins where circles overlap, whatever the order of the list', () => {
    const near = word('near', { x: 200, y: 150, radius: 15, depth: 30 })
    const far = word('far', { x: 205, y: 150, radius: 15, depth: 90 })
    expect(pick(frameOf([far, near]), 202, 150)?.id).toBe('near')
    expect(pick(frameOf([near, far]), 202, 150)?.id).toBe('near')
    // Outside the near word, still inside the far one.
    expect(pick(frameOf([far, near]), 219, 150)?.id).toBe('far')
  })

  it('a far word label over a nearer word circle picks the far word, because labels are painted over every circle', () => {
    const farWithLabel = word('far', { x: 100, y: 100, radius: 8, depth: 80, labelBox: { x: 120, y: 90, w: 60, h: 12 } })
    const nearWord = word('near', { x: 150, y: 100, radius: 10, depth: 20 })
    expect(pick(frameOf([farWithLabel, nearWord]), 150, 100)?.id).toBe('far')
    expect(pick(frameOf([nearWord, farWithLabel]), 150, 100)?.id).toBe('far')
    // Off the label, the near circle is all there is.
    expect(pick(frameOf([farWithLabel, nearWord]), 150, 108)?.id).toBe('near')
  })

  it('with no label at the point, the nearest circle still wins, whatever labels sit elsewhere', () => {
    const farWithLabel = word('far', { x: 100, y: 100, radius: 12, depth: 80, labelBox: { x: 300, y: 300, w: 60, h: 20 } })
    const nearWord = word('near', { x: 105, y: 100, radius: 12, depth: 20 })
    expect(pick(frameOf([farWithLabel, nearWord]), 102, 100)?.id).toBe('near')
    expect(pick(frameOf([nearWord, farWithLabel]), 102, 100)?.id).toBe('near')
  })

  it('a word whose own label and circle both hold the point is picked', () => {
    const a = word('a', { x: 100, y: 100, radius: 20, depth: 50, labelBox: { x: 110, y: 95, w: 50, h: 12 } })
    expect(pick(frameOf([a]), 115, 100)?.id).toBe('a')
  })

  it('a label over a circle of its own word or another at equal depth still picks the labelled word', () => {
    const circle = word('circle', { x: 100, y: 100, radius: 30, depth: 40 })
    const label = word('label', { x: 400, y: 400, radius: 3, depth: 40, labelBox: { x: 90, y: 90, w: 30, h: 20 } })
    expect(pick(frameOf([label, circle]), 100, 100)?.id).toBe('label')
    expect(pick(frameOf([circle, label]), 100, 100)?.id).toBe('label')
  })

  it('where label boxes do overlap, which a real frame never has, the nearer word wins', () => {
    const a = word('a', { x: 400, y: 400, radius: 3, depth: 70, labelBox: { x: 90, y: 90, w: 40, h: 20 } })
    const b = word('b', { x: 500, y: 500, radius: 3, depth: 20, labelBox: { x: 100, y: 95, w: 40, h: 20 } })
    expect(pick(frameOf([a, b]), 110, 100)?.id).toBe('b')
    expect(pick(frameOf([b, a]), 110, 100)?.id).toBe('b')
  })

  it('with a slop, an exact label hit beats an exact circle hit, and both beat a word only within reach', () => {
    const circle = word('circle', { x: 100, y: 100, radius: 30, depth: 5 })
    const label = word('label', { x: 400, y: 400, radius: 3, depth: 90, labelBox: { x: 90, y: 90, w: 30, h: 20 } })
    const nearby = word('nearby', { x: 140, y: 100, radius: 4, depth: 1 })
    expect(pick(frameOf([circle, label, nearby]), 100, 100, 20)?.id).toBe('label')
    expect(pick(frameOf([circle, nearby]), 100, 100, 20)?.id).toBe('circle')
    expect(pick(frameOf([nearby]), 100, 100, 50)?.id).toBe('nearby')
  })

  it('at equal depth the word drawn last, which is on top, wins', () => {
    const a = word('a', { x: 100, y: 100, radius: 20, depth: 40 })
    const b = word('b', { x: 105, y: 100, radius: 20, depth: 40 })
    expect(pick(frameOf([a, b]), 102, 100)?.id).toBe('b')
  })

  it.each([101, 202, 303, 404])('over many seeded frames, every point inside a shape picks the nearest word holding it (seed %i)', seed => {
    const frame = randomFrame(seed, 80)
    const rand = mulberry32(seed + 7)
    let sampled = 0
    for (const n of frame.nodes) {
      const points: Array<[number, number]> = []
      const angle = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * (n.radius - 0.01)
      points.push([n.x + r * Math.cos(angle), n.y + r * Math.sin(angle)], [n.x, n.y])
      if (n.labelBox) {
        const b = n.labelBox
        points.push([b.x + 0.01 + rand() * (b.w - 0.02), b.y + 0.01 + rand() * (b.h - 0.02)])
      }
      for (const [x, y] of points) {
        const expected = holders(frame, x, y)
        // The baseline: the point really is inside the shape it was drawn from.
        expect(expected.length).toBeGreaterThan(0)
        const got = pick(frame, x, y)
        expect(got).not.toBeNull()
        expect(inside(got!, x, y)).toBe(true)
        expect(got!.depth).toBe(expected[0].depth)
        sampled++
      }
    }
    expect(sampled).toBeGreaterThan(100)
  })

  it.each([101, 202, 303, 404])('over many seeded frames, a point outside every shape picks nothing (seed %i)', seed => {
    const frame = randomFrame(seed, 80)
    const rand = mulberry32(seed + 99)
    let clear = 0
    for (let i = 0; i < 4000; i++) {
      const x = rand() * W
      const y = rand() * H
      if (holders(frame, x, y).length > 0) continue
      // Keep a margin so float rounding at an edge cannot make the baseline disagree.
      const margin = 0.01
      const near = frame.nodes.some(n => inside({ ...n, radius: n.radius + margin, labelBox: n.labelBox && { x: n.labelBox.x - margin, y: n.labelBox.y - margin, w: n.labelBox.w + 2 * margin, h: n.labelBox.h + 2 * margin } }, x, y))
      if (near) continue
      expect(pick(frame, x, y)).toBeNull()
      clear++
    }
    expect(clear).toBeGreaterThan(1000)
  })

  describe.each(RATIOS)('at pixel ratio %f', ratio => {
    it('converts a device pixel to the CSS point at its centre', () => {
      expect(devicePixelToCss(0, ratio)).toBeCloseTo(0.5 / ratio, 12)
      expect(devicePixelToCss(7, ratio)).toBeCloseTo(7.5 / ratio, 12)
    })

    it('every device pixel whose centre is inside a shape picks the same word as the CSS point does', () => {
      const frame = randomFrame(5150 + ratio * 10, 60)
      const rand = mulberry32(31 + ratio * 10)
      let inShape = 0
      let outside = 0
      for (let i = 0; i < 6000; i++) {
        const px = Math.floor(rand() * W * ratio)
        const py = Math.floor(rand() * H * ratio)
        const cssX = devicePixelToCss(px, ratio)
        const cssY = devicePixelToCss(py, ratio)
        const expected = holders(frame, cssX, cssY)
        const got = pickDevicePixel(frame, px, py, ratio)
        // The two entry points are one rule, and neither depends on the ratio.
        expect(got).toBe(pick(frame, cssX, cssY))
        if (expected.length === 0) { expect(got).toBeNull(); outside++ } else { expect(got!.depth).toBe(expected[0].depth); inShape++ }
      }
      // Both branches were reached, so a pass is not a pass over empty space alone.
      expect(inShape).toBeGreaterThan(50)
      expect(outside).toBeGreaterThan(50)
    })

    it('the device pixels of a whole circle all pick its word, and the ring just outside picks nothing', () => {
      const f = frameOf([word('a', { x: 200.3, y: 150.7, radius: 9.2 })])
      const lo = Math.floor((200.3 - 12) * ratio)
      const hi = Math.ceil((200.3 + 12) * ratio)
      const loY = Math.floor((150.7 - 12) * ratio)
      const hiY = Math.ceil((150.7 + 12) * ratio)
      let hits = 0
      for (let px = lo; px <= hi; px++) {
        for (let py = loY; py <= hiY; py++) {
          const cx = devicePixelToCss(px, ratio)
          const cy = devicePixelToCss(py, ratio)
          const d = Math.hypot(cx - 200.3, cy - 150.7)
          const got = pickDevicePixel(f, px, py, ratio)
          if (d <= 9.2 - 1e-9) { expect(got?.id).toBe('a'); hits++ } else if (d > 9.2 + 1e-9) expect(got).toBeNull()
        }
      }
      expect(hits).toBeGreaterThan(Math.PI * 9.2 ** 2 * ratio * ratio * 0.9)
    })
  })

  it('is pure: the frame is not changed and the same point gives the same word', () => {
    const frame = randomFrame(77, 50)
    const before = JSON.stringify(frame)
    const first = pick(frame, 400, 300)
    for (let i = 0; i < 5; i++) expect(pick(frame, 400, 300)).toBe(first)
    expect(JSON.stringify(frame)).toBe(before)
  })
})

function line(x1: number, y1: number, x2: number, y2: number, over: Partial<DrawEdge> = {}): DrawEdge {
  return { a: 0, b: 1, x1, y1, x2, y2, colour: '#fff', opacity: 1, width: 1, lit: false, arrow: 0, particles: 0, particleSpeed: 0, ...over }
}
const edgesFrame = (edges: DrawEdge[]): Frame => ({ time: 0, nodes: [], edges, glow: 'off' })

/** Distance from a point to a segment, by the perpendicular where it lands inside and the nearer end where it does not. */
function distanceToSegment(e: DrawEdge, x: number, y: number): number {
  const dx = e.x2 - e.x1
  const dy = e.y2 - e.y1
  const len2 = dx * dx + dy * dy
  const along = len2 === 0 ? 0 : ((x - e.x1) * dx + (y - e.y1) * dy) / len2
  if (along > 0 && along < 1) return Math.abs((x - e.x1) * dy - (y - e.y1) * dx) / Math.sqrt(len2)
  const end = along <= 0 ? [e.x1, e.y1] : [e.x2, e.y2]
  return Math.hypot(x - end[0], y - end[1])
}

function randomEdges(seed: number, count: number): DrawEdge[] {
  const rand = mulberry32(seed)
  const between = (lo: number, hi: number) => lo + (hi - lo) * rand()
  const edges: DrawEdge[] = []
  for (let i = 0; i < count; i++) {
    // About one in four has an end cut at the near plane: no node there, but the line still has an end point.
    const clipped = rand() < 0.25
    edges.push(line(between(-100, W + 100), between(-100, H + 100), between(-100, W + 100), between(-100, H + 100), {
      a: clipped && rand() < 0.5 ? -1 : i,
      b: clipped ? (rand() < 0.5 ? -1 : i + 1) : i + 1,
      width: between(0.3, 6),
    }))
    if (edges[i].a === -1 && edges[i].b === -1) edges[i].b = i + 1
  }
  return edges
}

describe('Pick-Line: a point on a drawn line within its tolerance picks that line, and a word under the point always wins over a line', () => {
  it('picks a line from a point on it and from a point within the tolerance, not beyond', () => {
    const f = edgesFrame([line(100, 100, 300, 100)])
    expect(pickEdge(f, 200, 100, 6)).toBe(f.edges[0])
    expect(pickEdge(f, 200, 105.9, 6)).toBe(f.edges[0])
    expect(pickEdge(f, 200, 94.1, 6)).toBe(f.edges[0])
    expect(pickEdge(f, 200, 106.1, 6)).toBeNull()
  })

  it('measures to the segment, not the infinite line: past an end the reach is a circle round the end', () => {
    const f = edgesFrame([line(100, 100, 300, 100)])
    expect(pickEdge(f, 305, 100, 6)).toBe(f.edges[0])
    expect(pickEdge(f, 307, 100, 6)).toBeNull()
    expect(pickEdge(f, 304, 104, 6)).toBe(f.edges[0])
    expect(pickEdge(f, 306, 106, 6)).toBeNull()
  })

  it('reaches half the line width when that is more than the tolerance', () => {
    const f = edgesFrame([line(100, 100, 300, 100, { width: 20 })])
    expect(pickEdge(f, 200, 109, 2)).toBe(f.edges[0])
    expect(pickEdge(f, 200, 111, 2)).toBeNull()
    expect(pickEdge(f, 200, 103, 0)).toBe(f.edges[0])
  })

  it('the nearest line wins, whatever the list order, and at equal distance the later one on top', () => {
    const near = line(100, 100, 300, 100)
    const far = line(100, 104, 300, 104)
    expect(pickEdge(edgesFrame([near, far]), 200, 101, 8)).toBe(near)
    expect(pickEdge(edgesFrame([far, near]), 200, 101, 8)).toBe(near)
    const twin = line(100, 100, 300, 100)
    expect(pickEdge(edgesFrame([near, twin]), 200, 100, 8)).toBe(twin)
  })

  it('handles a line whose ends coincide, and a vertical and a diagonal one', () => {
    const dot = line(50, 50, 50, 50)
    expect(pickEdge(edgesFrame([dot]), 53, 54, 6)).toBe(dot)
    expect(pickEdge(edgesFrame([dot]), 53, 57, 6)).toBeNull()
    const diag = line(0, 0, 100, 100)
    expect(pickEdge(edgesFrame([diag]), 50, 54, 4)).toBe(diag)
    expect(pickEdge(edgesFrame([diag]), 50, 58, 4)).toBeNull()
  })

  it('returns null for no lines and for a point that is not a number', () => {
    expect(pickEdge(edgesFrame([]), 1, 1, 6)).toBeNull()
    expect(pickEdge(edgesFrame([line(0, 0, 10, 10)]), NaN, 1, 6)).toBeNull()
  })

  it('picks a line cut at the near plane from its cut end, whether a or b is -1', () => {
    const cutA = line(0, 300, 400, 300, { a: -1, b: 3 })
    const cutB = line(0, 100, 400, 100, { a: 2, b: -1 })
    const f = edgesFrame([cutA, cutB])
    expect(pickEdge(f, 2, 300, 6)).toBe(cutA)
    expect(pickEdge(f, 2, 100, 6)).toBe(cutB)
    expect(pickEdge(f, 399, 100, 6)).toBe(cutB)
  })

  it.each([11, 22, 33, 44])('over seeded frames, every point sampled within reach picks the nearest line, and one beyond every reach picks none (seed %i)', seed => {
    const edges = randomEdges(seed, 60)
    const f = edgesFrame(edges)
    const rand = mulberry32(seed + 5)
    const tolerance = 6
    let hit = 0
    let miss = 0
    for (let i = 0; i < 5000; i++) {
      const x = rand() * W
      const y = rand() * H
      const reaching = edges.filter(e => distanceToSegment(e, x, y) <= Math.max(tolerance, e.width / 2))
      const got = pickEdge(f, x, y, tolerance)
      if (reaching.length === 0) {
        // Keep a hair of margin so the oracle and the code cannot disagree at an exact edge.
        if (edges.every(e => distanceToSegment(e, x, y) > Math.max(tolerance, e.width / 2) + 1e-6)) { expect(got).toBeNull(); miss++ }
      } else if (reaching.every(e => Math.abs(distanceToSegment(e, x, y) - Math.max(tolerance, e.width / 2)) > 1e-6)) {
        expect(got).not.toBeNull()
        const best = Math.min(...reaching.map(e => distanceToSegment(e, x, y)))
        expect(distanceToSegment(got!, x, y)).toBeCloseTo(best, 9)
        hit++
      }
    }
    expect(edges.some(e => e.a === -1 || e.b === -1)).toBe(true)
    expect(hit).toBeGreaterThan(100)
    expect(miss).toBeGreaterThan(100)
  })

  it('sampling along a clipped line itself always picks a line, and the line when nothing is nearer', () => {
    const edges = randomEdges(808, 1)
    const f = edgesFrame(edges)
    for (let t = 0; t <= 1; t += 0.05) {
      const e = edges[0]
      expect(pickEdge(f, e.x1 + (e.x2 - e.x1) * t, e.y1 + (e.y2 - e.y1) * t, 2)).toBe(e)
    }
  })

  it('does not change the frame', () => {
    const f = edgesFrame(randomEdges(9, 20))
    const before = JSON.stringify(f)
    pickEdge(f, 100, 100, 6)
    expect(JSON.stringify(f)).toBe(before)
  })
})

/** How far a point is from a word's drawn shapes: 0 inside, else the gap to the nearer of circle and label box. */
function gap(n: DrawNode, x: number, y: number): number {
  const circle = n.radius > 0 ? Math.max(0, Math.hypot(x - n.x, y - n.y) - n.radius) : Infinity
  const b = n.labelBox
  const box = b && b.w > 0 && b.h > 0 ? Math.hypot(Math.max(b.x - x, 0, x - (b.x + b.w)), Math.max(b.y - y, 0, y - (b.y + b.h))) : Infinity
  return Math.min(circle, box)
}

describe('Pick-Within-Reach: with a slop, a point that hits no word picks the nearest word within reach, and an exact hit always wins', () => {
  it('with no slop, or slop 0, the exact rule holds and a near miss picks nothing', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 10 })])
    expect(pick(f, 215, 150)).toBeNull()
    expect(pick(f, 215, 150, 0)).toBeNull()
    expect(pick(f, 205, 150, 0)?.id).toBe('a')
  })

  it('picks a word whose circle is within the slop, and not one beyond it', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 10 })])
    expect(pick(f, 215, 150, 6)?.id).toBe('a')
    expect(pick(f, 216, 150, 6)?.id).toBe('a')
    expect(pick(f, 216.01, 150, 6)).toBeNull()
  })

  it('reaches a label box from outside it, by the gap to its nearest side or corner', () => {
    const f = frameOf([word('a', { x: 50, y: 50, radius: 3, labelBox: { x: 200, y: 100, w: 60, h: 14 } })])
    expect(pick(f, 266, 107, 8)?.id).toBe('a')
    expect(pick(f, 269, 107, 8)).toBeNull()
    // Diagonal from a corner: 5 and 5 away is about 7.07.
    expect(pick(f, 265, 119, 8)?.id).toBe('a')
    expect(pick(f, 267, 121, 8)).toBeNull()
  })

  it('an exact hit wins over a nearer-in-depth word that is only within reach', () => {
    const exactFar = word('exact', { x: 200, y: 150, radius: 10, depth: 300 })
    const nearbyNear = word('nearby', { x: 225, y: 150, radius: 10, depth: 20 })
    // The point is inside exact and 5 px from nearby.
    expect(pick(frameOf([exactFar, nearbyNear]), 208, 150, 20)?.id).toBe('exact')
    expect(pick(frameOf([nearbyNear, exactFar]), 208, 150, 20)?.id).toBe('exact')
  })

  it('among words only within reach, the one with the smaller gap wins, not the nearer in depth', () => {
    const closeButDeep = word('close', { x: 200, y: 150, radius: 10, depth: 300 })
    const farButNear = word('far', { x: 240, y: 150, radius: 10, depth: 10 })
    expect(pick(frameOf([closeButDeep, farButNear]), 215, 150, 20)?.id).toBe('close')
    expect(pick(frameOf([farButNear, closeButDeep]), 215, 150, 20)?.id).toBe('close')
  })

  it('at an equal gap the nearer in depth wins, then the one drawn last', () => {
    const a = word('a', { x: 100, y: 100, radius: 10, depth: 80 })
    const b = word('b', { x: 140, y: 100, radius: 10, depth: 30 })
    expect(pick(frameOf([a, b]), 120, 100, 15)?.id).toBe('b')
    const c = word('c', { x: 140, y: 100, radius: 10, depth: 80 })
    expect(pick(frameOf([a, c]), 120, 100, 15)?.id).toBe('c')
  })

  it('does not reach a word with no drawn circle or a hidden label', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 0, labelBox: null })])
    expect(pick(f, 202, 150, 20)).toBeNull()
  })

  it('a bad slop or point picks nothing extra', () => {
    const f = frameOf([word('a', { x: 200, y: 150, radius: 10 })])
    expect(pick(f, 215, 150, NaN)).toBeNull()
    expect(pick(f, 215, 150, -5)).toBeNull()
    expect(pick(f, NaN, 150, 20)).toBeNull()
  })

  it.each([101, 202, 303, 404])('over seeded frames, slop 0 equals the exact rule, and any slop picks an exact hit when there is one, else the smallest gap within reach (seed %i)', seed => {
    const frame = randomFrame(seed, 80)
    const rand = mulberry32(seed + 3)
    let exact = 0
    let reached = 0
    let none = 0
    for (let i = 0; i < 4000; i++) {
      const x = rand() * W
      const y = rand() * H
      const slop = rand() * 20
      expect(pick(frame, x, y, 0)).toBe(pick(frame, x, y))
      const holding = holders(frame, x, y)
      const got = pick(frame, x, y, slop)
      if (holding.length > 0) {
        expect(got!.depth).toBe(holding[0].depth)
        exact++
        continue
      }
      const gaps = frame.nodes.map(n => gap(n, x, y)).filter(g => g <= slop)
      if (gaps.length === 0) {
        // A hair of margin: skip points whose nearest gap is within rounding of the reach.
        if (frame.nodes.every(n => gap(n, x, y) > slop + 1e-6)) { expect(got).toBeNull(); none++ }
      } else if (gaps.every(g => Math.abs(g - slop) > 1e-6)) {
        expect(got).not.toBeNull()
        expect(gap(got!, x, y)).toBeCloseTo(Math.min(...gaps), 9)
        reached++
      }
    }
    // Every branch was reached, so a pass is not a pass over one of them alone.
    expect(exact).toBeGreaterThan(50)
    expect(reached).toBeGreaterThan(100)
    expect(none).toBeGreaterThan(100)
  })

  it.each(RATIOS)('the slop is in CSS pixels, so the device pixel path gives the same word at ratio %f', ratio => {
    const frame = randomFrame(66, 60)
    const rand = mulberry32(12)
    for (let i = 0; i < 500; i++) {
      const px = Math.floor(rand() * W * ratio)
      const py = Math.floor(rand() * H * ratio)
      expect(pickDevicePixel(frame, px, py, ratio, 16)).toBe(pick(frame, devicePixelToCss(px, ratio), devicePixelToCss(py, ratio), 16))
    }
  })
})

describe('Invisible-Is-Not-Picked: a word or line drawn at zero opacity is not there to click', () => {
  it('a word at zero opacity is not picked from its circle or its label, and does not hide the word behind it', () => {
    const ghost = word('ghost', { x: 200, y: 150, radius: 12, depth: 10, opacity: 0, labelBox: { x: 220, y: 140, w: 40, h: 20 } })
    const behind = word('behind', { x: 205, y: 150, radius: 12, depth: 90 })
    expect(pick(frameOf([behind, ghost]), 200, 150)?.id).toBe('behind')
    expect(pick(frameOf([ghost]), 200, 150)).toBeNull()
    expect(pick(frameOf([ghost]), 240, 150)).toBeNull()
  })

  it('a word at zero opacity is not reached by the slop either, and the next one is', () => {
    const ghost = word('ghost', { x: 200, y: 150, radius: 10, depth: 10, opacity: 0 })
    const faint = word('faint', { x: 240, y: 150, radius: 10, depth: 50, opacity: 0.02 })
    expect(pick(frameOf([ghost]), 215, 150, 20)).toBeNull()
    expect(pick(frameOf([faint, ghost]), 215, 150, 20)?.id).toBe('faint')
  })

  it('a barely visible word is still picked', () => {
    expect(pick(frameOf([word('a', { opacity: 0.01 })]), 100, 100)?.id).toBe('a')
  })

  it('a line at zero opacity is not picked, and does not hide the one under it', () => {
    const gone = line(100, 100, 300, 100, { opacity: 0 })
    const shown = line(100, 103, 300, 103, { opacity: 0.2 })
    expect(pickEdge(edgesFrame([shown, gone]), 200, 100, 8)).toBe(shown)
    expect(pickEdge(edgesFrame([gone]), 200, 100, 8)).toBeNull()
  })

  it('a line is also kept to the accept predicate, which sees the line', () => {
    const lit = line(100, 100, 300, 100, { lit: true })
    const plain = line(100, 101, 300, 101)
    const seen: DrawEdge[] = []
    const got = pickEdge(edgesFrame([lit, plain]), 200, 101, 8, e => { seen.push(e); return !e.lit })
    expect(got).toBe(plain)
    expect(seen).toContain(lit)
    expect(pickEdge(edgesFrame([lit]), 200, 100, 8, e => !e.lit)).toBeNull()
  })

  it('accept cannot bring back a line at zero opacity', () => {
    expect(pickEdge(edgesFrame([line(100, 100, 300, 100, { opacity: 0 })]), 200, 100, 8, () => true)).toBeNull()
  })
})
