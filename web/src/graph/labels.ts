// Label placement: decides which labels are drawn this frame and where, so no
// two drawn labels overlap. It fills DrawNode.labelBox, which the canvas layer
// draws and the hit test reads, so a label is clicked where it is seen.
//
// Labels are placed one at a time in rank order. Each tries a few spots by its
// word and takes the first that is clear; a label with no clear spot gives way
// (its box stays null). The central word and lit-path labels never give way: if
// all their spots are taken by each other, they slide up or down to the nearest
// clear space instead.
//
// Placed boxes go into a uniform grid, so testing a spot looks only at the
// labels in the cells it touches. Placed labels never overlap, so a cell holds
// a bounded number of them, and a spot costs a bounded number of comparisons
// whatever the word count: placement is O(N) after an O(N log N) sort.
// Worst case: the slide for labels that never give way compares against every
// such label already placed, which is O(M^2) for M of them. M is the central
// word plus the lit path, a handful in practice.

import type { DrawNode, Frame, LabelBox, NodeKind } from './frame'

/** Width of `text` in CSS pixels, drawn in the label font for `kind`. */
export type MeasureText = (text: string, kind: NodeKind) => number

export interface LabelStyle {
  font: string
  /** Box height, CSS pixels. */
  height: number
  /** Space either side of the text, inside the box. */
  padX: number
  /** Drawn as a pill centred on its word, standing in for the word's mark. */
  pill: boolean
}

const HEADING = '"Playfair Display", Georgia, serif'
const BODY = '"Crimson Text", Georgia, serif'
const WORD: LabelStyle = { font: `500 15px ${BODY}`, height: 18, padX: 2, pill: false }
const CENTRE: LabelStyle = { font: `600 16px ${HEADING}`, height: 30, padX: 15, pill: true }

export const LABEL_STYLES: Record<NodeKind, LabelStyle> = {
  central: CENTRE,
  'forest-source': CENTRE,
  'forest-endpoint': { font: `600 15px ${BODY}`, height: 26, padX: 11, pill: true },
  'forest-hop': { font: `italic 400 14px ${BODY}`, height: 18, padX: 2, pill: false },
  common: WORD,
  unusual: WORD,
  rare: WORD,
}

/** Space between a mark such as the live star and the label text. */
export const MARK_GAP = 5
/** Room on every side of a selected word's label for its selection ring. */
export const SELECT_RING = 4
/** Least space kept between two drawn labels. */
export const LABEL_GAP = 2
/** Space between a word's mark and a label set beside it. */
const BESIDE = 4
/** Least space kept between a label and the viewport's edge. */
const EDGE = 4
const CELL = 64

/** Rank order for placement; the first two never give way. */
const TIER = { centre: 0, lit: 1, selected: 2, hovered: 3, word: 4 } as const

const isCentre = (n: DrawNode) => n.kind === 'central' || n.kind === 'forest-source'

/** The label box's size for a word, before it is placed. */
function labelSize(n: DrawNode, measure: MeasureText): { w: number; h: number } {
  const style = LABEL_STYLES[n.kind]
  const mark = n.mark ? measure(n.mark, n.kind) + MARK_GAP : 0
  const ring = n.selected ? 2 * SELECT_RING : 0
  return { w: mark + measure(n.label, n.kind) + 2 * style.padX + ring, h: style.height + ring }
}

export interface Viewport {
  width: number
  height: number
}

export interface PlaceOptions {
  /** CSS pixels. When given, labels that may give way stay on screen. */
  viewport?: Viewport | null
  /** Counts box comparisons, to check the cost stays linear. */
  stats?: { comparisons: number }
}

const clamp = (v: number, lo: number, hi: number) => (hi < lo ? lo : Math.min(hi, Math.max(lo, v)))

const onScreen = (b: LabelBox, v: Viewport) => b.x >= EDGE && b.y >= EDGE && b.x + b.w <= v.width - EDGE && b.y + b.h <= v.height - EDGE

/** Spots to try, best first: pills sit on their word, other labels beside it. */
function spots(n: DrawNode, w: number, h: number, v: Viewport | null): LabelBox[] {
  if (LABEL_STYLES[n.kind].pill) {
    // A pill on a word near the edge slides inward rather than being cut off.
    const inView = v && n.x >= 0 && n.x <= v.width && n.y >= 0 && n.y <= v.height
    const x = inView ? clamp(n.x - w / 2, EDGE, v.width - EDGE - w) : n.x - w / 2
    const y = inView ? clamp(n.y - h / 2, EDGE, v.height - EDGE - h) : n.y - h / 2
    return [{ x, y, w, h }]
  }
  const off = Math.max(n.radius, 3) + BESIDE
  return [
    { x: n.x + off, y: n.y - h / 2, w, h },
    { x: n.x - off - w, y: n.y - h / 2, w, h },
    { x: n.x - w / 2, y: n.y - off - h, w, h },
    { x: n.x - w / 2, y: n.y + off, w, h },
  ]
}

const clash = (a: LabelBox, b: LabelBox) =>
  a.x < b.x + b.w + LABEL_GAP && b.x < a.x + a.w + LABEL_GAP && a.y < b.y + b.h + LABEL_GAP && b.y < a.y + a.h + LABEL_GAP

interface Grid {
  clear(box: LabelBox): boolean
  add(box: LabelBox): void
}

function createGrid(stats: { comparisons: number }): Grid {
  const cells = new Map<number, LabelBox[]>()
  // Distinct cells may share a key; that costs a few extra comparisons, never a wrong answer.
  const key = (cx: number, cy: number) => cx * 2097152 + cy
  const span = (box: LabelBox, visit: (k: number) => boolean | void): boolean => {
    const x0 = Math.floor((box.x - LABEL_GAP) / CELL), x1 = Math.floor((box.x + box.w + LABEL_GAP) / CELL)
    const y0 = Math.floor((box.y - LABEL_GAP) / CELL), y1 = Math.floor((box.y + box.h + LABEL_GAP) / CELL)
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) if (visit(key(cx, cy)) === false) return false
    return true
  }
  return {
    clear: box => span(box, k => {
      const list = cells.get(k)
      if (!list) return
      stats.comparisons += list.length
      for (const other of list) if (clash(box, other)) return false
    }),
    add: box => {
      span(box, k => {
        const list = cells.get(k)
        if (list) list.push(box)
        else cells.set(k, [box])
      })
    },
  }
}

/**
 * The nearest clear space straight above or below `box`, clear of every box in
 * `placed`. Always finds one: the boxes block finitely many bands of height.
 */
function slide(box: LabelBox, placed: readonly LabelBox[]): LabelBox {
  const bands: Array<[number, number]> = []
  for (const p of placed) {
    if (box.x < p.x + p.w + LABEL_GAP && p.x < box.x + box.w + LABEL_GAP) bands.push([p.y - box.h - LABEL_GAP, p.y + p.h + LABEL_GAP])
  }
  bands.sort((p, q) => p[0] - q[0])
  // A tiny step past a band's edge, so rounding cannot leave the box touching it.
  const NUDGE = 0.01
  let start = -Infinity
  let end = -Infinity
  for (const [s, e] of bands) {
    // Bands that touch merge, so the nudged edge of one never lands inside the next.
    if (s < end + 2 * NUDGE) {
      end = Math.max(end, e)
      continue
    }
    if (box.y > start && box.y < end) break
    start = s
    end = e
  }
  if (!(box.y > start && box.y < end)) return box
  const up = start - NUDGE
  const down = end + NUDGE
  return { ...box, y: box.y - up <= down - box.y ? up : down }
}

/**
 * Fill each word's `labelBox` with where its label is drawn, in CSS pixels, or
 * leave it null where the label gives way. A ghost is labelled only while it is
 * `hoverId`, unless it is central or lit. Mutates the frame's nodes only.
 */
export function placeLabels(frame: Frame, measure: MeasureText, hoverId: string | null = null, options: PlaceOptions = {}): void {
  const viewport = options.viewport ?? null
  const nodes = frame.nodes
  const order: number[] = []
  const tier = new Uint8Array(nodes.length)
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    n.labelBox = null
    const hovered = n.id === hoverId
    tier[i] = isCentre(n) ? TIER.centre : n.lit ? TIER.lit : n.selected ? TIER.selected : hovered ? TIER.hovered : TIER.word
    // A word at zero opacity is not drawn, and a label at zero opacity is not seen
    // (a ghost's label shows in full while it has one), so neither takes a box.
    const unseen = !(n.opacity > 0) || !(n.ghost || n.labelOpacity > 0)
    if (!n.label || unseen || (n.ghost && !hovered && tier[i] > TIER.lit) || !Number.isFinite(n.x) || !Number.isFinite(n.y)) continue
    order.push(i)
  }
  // Ties fall to the nearer word, then to frame order, so equal frames place equally.
  order.sort((p, q) => tier[p] - tier[q] || nodes[p].depth - nodes[q].depth || p - q)

  const grid = createGrid(options.stats ?? { comparisons: 0 })
  const placedMust: LabelBox[] = []
  for (const i of order) {
    const n = nodes[i]
    const must = tier[i] <= TIER.lit
    const { w, h } = labelSize(n, measure)
    const all = spots(n, w, h, viewport)
    // A label that may give way takes only on-screen spots; one that may not tries those first.
    const seen = viewport ? all.filter(b => onScreen(b, viewport)) : all
    const tries = must && viewport ? [...seen, ...all.filter(b => !onScreen(b, viewport))] : seen
    let box = tries.find(b => grid.clear(b)) ?? null
    if (!box && must) box = slide(all[0], placedMust)
    if (!box) continue
    n.labelBox = box
    grid.add(box)
    if (must) placedMust.push(box)
  }
}
