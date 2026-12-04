// Which word is under a point, answered from the same frame the layers drew, so
// a click cannot land on something the picture does not show.
//
// A word is its circle (x, y, radius) and, when label placement gave it one, its
// label box (labelBox is null for a hidden label, which is never hit). Points
// are CSS pixels from the viewport's top left, as in Frame. The edges of both
// shapes count as inside.
//
// The canvas paints every label over every word mark, so that labels stay
// readable; pick follows the picture. The rule: a point inside any drawn label
// box picks that label's word, over any circle. Otherwise the nearest circle
// wins. Labels never overlap, so at most one box holds a point; if boxes do
// overlap (a frame that skipped label placement) the nearer word wins. Nearest
// is the smallest depth; at equal depth the later word in the list, which was
// painted last and so sits on top.
//
// `pick` takes an optional slop for fingertips (see its comment), and `pickEdge`
// answers for drawn lines. The component asks `pick` first and `pickEdge` only
// when no word is hit.
//
// A word or line at zero opacity is not drawn, so it is not picked.
//
// Cost per call: one pass over the drawn words (or lines), a few comparisons
// each, no allocation. O(N). Measured at 1,000 words, half with a label box, on
// random points: about 12 microseconds for an exact pick and about 17 with a slop
// of 22 and no exact hit (the first slop version, with a hypot per word, took 49).
// Far under a frame either way, so no spatial index is kept.

import type { DrawEdge, DrawNode, Frame } from './frame'

function holdsLabel(n: DrawNode, x: number, y: number): boolean {
  const b = n.labelBox
  // NaN fails every comparison, so a bad point or box hits nothing.
  return b !== null && b.w > 0 && b.h > 0 && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h
}

function holdsCircle(n: DrawNode, x: number, y: number): boolean {
  const dx = x - n.x
  const dy = y - n.y
  return n.radius > 0 && dx * dx + dy * dy <= n.radius * n.radius
}

/**
 * Squared CSS pixels from the point to the nearer of the word's drawn circle and
 * label box, or Infinity when both are farther than `reach`. Squared throughout:
 * the one square root is for a circle already known to be within reach.
 */
function gap2(n: DrawNode, x: number, y: number, reach: number): number {
  let g = Infinity
  if (n.radius > 0) {
    const dx = x - n.x
    const dy = y - n.y
    const d2 = dx * dx + dy * dy
    const r = n.radius + reach
    if (d2 <= r * r) {
      const d = Math.sqrt(d2) - n.radius
      g = d > 0 ? d * d : 0
    }
  }
  const b = n.labelBox
  if (b !== null && b.w > 0 && b.h > 0) {
    const dx = Math.max(b.x - x, 0, x - (b.x + b.w))
    const dy = Math.max(b.y - y, 0, y - (b.y + b.h))
    const d2 = dx * dx + dy * dy
    if (d2 <= reach * reach && d2 < g) g = d2
  }
  return g
}

/**
 * The drawn word under the point, or null. A word at zero opacity is not drawn,
 * so it is never picked, exactly or by slop.
 *
 * With `slop` 0 (the default) only a point inside a word's circle or label box
 * hits: a label box first (over any circle), else the nearest circle. With
 * `slop` above 0 (a fingertip: pass
 * about 22 CSS pixels for touch, so that a dot with no label reaches a 44 pixel
 * target, and 0 for a mouse), a point that hits nothing exactly picks the word
 * whose circle or label box is nearest within `slop` pixels; at an equal gap
 * the nearer in depth, then the one drawn last. The order is an exact label hit,
 * then an exact circle hit, then the nearest within slop: an exact hit always
 * wins over a near one, whatever their depths.
 *
 * Cost: one pass over the drawn words, no allocation. With slop and no exact
 * hit it also works out a squared gap per word, which is what the numbers in
 * the file header measure.
 */
export function pick(frame: Frame, x: number, y: number, slop = 0): DrawNode | null {
  let label: DrawNode | null = null
  let circle: DrawNode | null = null
  let near: DrawNode | null = null
  let nearGap2 = Infinity
  const reach = slop > 0 ? slop : 0
  for (const n of frame.nodes) {
    if (!(n.opacity > 0)) continue
    if (holdsLabel(n, x, y)) {
      if (label === null || n.depth <= label.depth) label = n
    } else if (holdsCircle(n, x, y)) {
      if (circle === null || n.depth <= circle.depth) circle = n
    } else if (reach > 0 && label === null && circle === null) {
      const g2 = gap2(n, x, y, reach)
      if (g2 < Infinity && (g2 < nearGap2 || (g2 === nearGap2 && n.depth <= near!.depth))) {
        near = n
        nearGap2 = g2
      }
    }
  }
  return label ?? circle ?? near
}

/** The CSS coordinate at the centre of a device pixel, at the given pixel ratio. */
export const devicePixelToCss = (devicePixel: number, pixelRatio: number): number => (devicePixel + 0.5) / pixelRatio

/** `pick` for a device pixel index, as a canvas at `pixelRatio` counts them. Same rule, same answer. */
export function pickDevicePixel(frame: Frame, px: number, py: number, pixelRatio: number, slop = 0): DrawNode | null {
  return pick(frame, devicePixelToCss(px, pixelRatio), devicePixelToCss(py, pixelRatio), slop)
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
 * A line at zero opacity is never picked. `accept`, if given, is asked of each
 * remaining line and can only exclude more (say, lines of one kind).
 *
 * Cost: one pass over the drawn lines, no allocation; O(L) per call.
 */
export function pickEdge(frame: Frame, x: number, y: number, tolerance: number, accept?: (edge: DrawEdge) => boolean): DrawEdge | null {
  let best: DrawEdge | null = null
  let bestD2 = Infinity
  for (const e of frame.edges) {
    // A line at zero opacity is not drawn; `accept` can only narrow further.
    if (!(e.opacity > 0) || (accept && !accept(e))) continue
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
