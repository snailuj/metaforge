// Which word is under a point, answered from the same frame the layers drew, so
// a click cannot land on something the picture does not show.
//
// A word is its circle (x, y, radius) and, when label placement gave it one, its
// label box (labelBox is null for a hidden label, which is never hit). Points
// are CSS pixels from the viewport's top left, as in Frame. The edges of both
// shapes count as inside. The nearest word wins: smallest depth; at equal depth
// the later word in the list, which was painted last and so sits on top.
//
// Cost per call: one pass over the drawn words, two comparisons each, no
// allocation. O(N) in drawn words; at 1,000 words that is a few microseconds,
// far under a frame, so no spatial index is kept.

import type { DrawEdge, DrawNode, Frame } from './frame'

function holds(n: DrawNode, x: number, y: number): boolean {
  const dx = x - n.x
  const dy = y - n.y
  if (n.radius > 0 && dx * dx + dy * dy <= n.radius * n.radius) return true
  const b = n.labelBox
  // NaN fails every comparison, so a bad point or box hits nothing.
  return b !== null && b.w > 0 && b.h > 0 && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h
}

/** The nearest drawn word whose circle or label holds the point, or null. */
export function pick(frame: Frame, x: number, y: number): DrawNode | null {
  let best: DrawNode | null = null
  for (const n of frame.nodes) {
    if (best !== null && n.depth > best.depth) continue
    if (holds(n, x, y)) best = n
  }
  return best
}

/** The CSS coordinate at the centre of a device pixel, at the given pixel ratio. */
export const devicePixelToCss = (devicePixel: number, pixelRatio: number): number => (devicePixel + 0.5) / pixelRatio

/** `pick` for a device pixel index, as a canvas at `pixelRatio` counts them. Same rule, same answer. */
export function pickDevicePixel(frame: Frame, px: number, py: number, pixelRatio: number): DrawNode | null {
  return pick(frame, devicePixelToCss(px, pixelRatio), devicePixelToCss(py, pixelRatio))
}

/** Squared distance from a point to the segment (x1, y1)-(x2, y2). */
function segmentDistance2(e: DrawEdge, x: number, y: number): number {
  const dx = e.x2 - e.x1
  const dy = e.y2 - e.y1
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - e.x1) * dx + (y - e.y1) * dy) / len2))
  const px = e.x1 + t * dx - x
  const py = e.y1 + t * dy - y
  return px * px + py * py
}

/**
 * The drawn line nearest the point, or null. A line is reached from anywhere
 * within `max(tolerance, width / 2)` CSS pixels of its segment, ends included,
 * so a thin line is still clickable and a wide one is hit across its width.
 * Lines are measured from x1, y1, x2, y2, which are already cut at the near
 * plane, so a line with one end behind the viewer (a or b is -1) is picked
 * along the part that is drawn.
 *
 * Precedence: a word under the point always wins over a line. This function
 * knows nothing of words; the component calls `pick` first and asks for a line
 * only when that returns null. At equal distance the later line, painted last,
 * wins.
 *
 * Cost: one pass over the drawn lines, no allocation; O(L) per call.
 */
export function pickEdge(frame: Frame, x: number, y: number, tolerance: number): DrawEdge | null {
  let best: DrawEdge | null = null
  let bestD2 = Infinity
  for (const e of frame.edges) {
    const reach = Math.max(tolerance, e.width / 2)
    const d2 = segmentDistance2(e, x, y)
    // NaN fails both comparisons, so a bad point or line hits nothing.
    if (d2 <= reach * reach && d2 <= bestD2) {
      best = e
      bestD2 = d2
    }
  }
  return best
}
