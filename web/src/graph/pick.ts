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

import type { DrawNode, Frame } from './frame'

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
