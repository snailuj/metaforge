// Label placement: decides which labels are drawn this frame and where. It
// fills DrawNode.labelBox, which the canvas layer draws and the hit test reads,
// so a label is clicked where it is seen.
//
// The rule (Labels-Never-Overlap, as amended): no two drawn labels come closer
// than LABEL_GAP, and with a viewport every drawn label lies on screen. The
// central word's label is always drawn. Lit labels are drawn while there is
// free space for them; when there is none they give way, lit hops before lit
// endpoints, then farther before nearer. Any other label gives way whenever
// its spots are taken.
//
// Labels are placed one at a time in rank order: the central word, lit
// endpoints, other lit words, the selected word, the hovered word, then the
// rest; nearer first within each. A label never moves for one ranked below it.
// The selected and hovered words rank above nearer plain words; the plan's
// Risks section does not list that.
//
// Each label tries a few spots by its word and takes the first that is clear
// and on screen. A pill sits on its word, pulled in from the viewport's edge
// while its word is in view (the central pill always is). A text label sits
// right, left, above or below its word. A central or lit label with no clear
// spot slides up or down its column to the nearest clear space: inside the
// viewport, or within SLIDE_REACH when there is none. If the column is full,
// a lit label gives way.
//
// A label whose spots lie far off screen is dropped before it reaches the
// grid: with a viewport, an off-screen spot is never placed; without one, a
// word beyond FAR is skipped. Past 2^53 a grid walk that adds 1 never ends.
//
// Cost: placed boxes go into a uniform grid of CELL pixels, so testing a spot
// looks only at labels in the cells it touches. Placed labels keep apart, so a
// cell holds a bounded number of them and a spot costs a bounded number of
// comparisons. A slide scans one column of cells, bounded by the viewport's
// height or by SLIDE_REACH, so it is bounded too. Placement is O(N) after an
// O(N log N) sort, piled or spread out, all lit or none; `stats` counts every
// box comparison, slides included.
// Allocation: one LabelBox per drawn label, which the frame keeps. The spots,
// sort keys, grid cell lists and slide bands are scratch kept between calls,
// so placeLabels is not re-entrant.

import type { DrawNode, Frame, LabelBox, NodeKind } from './frame'

/** Width of `text` in CSS pixels, drawn in the label font for `kind`. */
export type MeasureText = (text: string, kind: NodeKind) => number

export interface LabelStyle {
  font: string
  /** Box height, CSS pixels. */
  height: number
  /** Space either side of the text, inside the box. */
  padX: number
  /** Drawn as a pill centred on its word, over the word's mark. */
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

/** How far a central or lit label may slide up or down when there is no viewport, CSS pixels. */
const SLIDE_REACH = 1024
/** With no viewport, a word farther than this from the origin, CSS pixels, gets no label. */
const FAR = 1e6
/** A tiny step past a band's edge, so rounding cannot leave a slid box touching the one it cleared. */
const NUDGE = 0.01

/** Rank order for placement. Up to LAST_MUST a label slides rather than give way at once. */
const TIER = { centre: 0, litEndpoint: 1, lit: 2, selected: 3, hovered: 4, word: 5 } as const
const LAST_MUST = TIER.lit

const isCentre = (n: DrawNode) => n.kind === 'central' || n.kind === 'forest-source'

export interface Viewport {
  width: number
  height: number
}

export interface PlaceOptions {
  /** CSS pixels. When given, every drawn label stays on screen. */
  viewport?: Viewport | null
  /** Counts box comparisons, slides included, to check the cost stays linear. */
  stats?: { comparisons: number }
}

const clamp = (v: number, lo: number, hi: number) => (hi < lo ? lo : Math.min(hi, Math.max(lo, v)))

const onScreen = (b: LabelBox, v: Viewport) => b.x >= EDGE && b.y >= EDGE && b.x + b.w <= v.width - EDGE && b.y + b.h <= v.height - EDGE

const inView = (n: DrawNode, v: Viewport) => n.x >= 0 && n.x <= v.width && n.y >= 0 && n.y <= v.height

const clash = (a: LabelBox, b: LabelBox) =>
  a.x < b.x + b.w + LABEL_GAP && b.x < a.x + a.w + LABEL_GAP && a.y < b.y + b.h + LABEL_GAP && b.y < a.y + a.h + LABEL_GAP

// Scratch kept between calls; see Allocation in the header.
const spotBoxes: LabelBox[] = [0, 1, 2, 3].map(() => ({ x: 0, y: 0, w: 0, h: 0 }))
const order: number[] = []
let tierOf = new Uint8Array(64)
let depthOf = new Float64Array(64)
// A NaN depth ranks last (see the loop); comparing, not subtracting, keeps equal infinities equal.
const byRank = (p: number, q: number) =>
  tierOf[p] - tierOf[q] || (depthOf[p] < depthOf[q] ? -1 : depthOf[p] > depthOf[q] ? 1 : 0)
// Cell lists stay in the map between calls and are emptied, not deleted: clearing
// a Map gives it a new table, which then regrows cell by cell.
const cells = new Map<number, LabelBox[]>()
const usedLists: LabelBox[][] = []
/** Past this many cells (only without a viewport, where words can be anywhere) the map starts afresh. */
const MAX_CELLS = 4096
let bandStart = new Float64Array(64)
let bandEnd = new Float64Array(64)
const bandOrder: number[] = []
const NO_STATS = { comparisons: 0 }
let stats = NO_STATS

// Distinct cells may share a key; that costs a few extra comparisons, never a wrong answer.
const cellKey = (cx: number, cy: number) => cx * 2097152 + cy
const cellOf = (v: number) => Math.floor(v / CELL)

function resetGrid(): void {
  for (let k = 0; k < usedLists.length; k++) usedLists[k].length = 0
  usedLists.length = 0
  if (cells.size > MAX_CELLS) cells.clear()
}

/** No placed label is closer than LABEL_GAP to this box. */
function isClear(box: LabelBox): boolean {
  const x1 = cellOf(box.x + box.w + LABEL_GAP), y1 = cellOf(box.y + box.h + LABEL_GAP)
  for (let cx = cellOf(box.x - LABEL_GAP); cx <= x1; cx++) {
    for (let cy = cellOf(box.y - LABEL_GAP); cy <= y1; cy++) {
      const list = cells.get(cellKey(cx, cy))
      if (!list) continue
      stats.comparisons += list.length
      for (let k = 0; k < list.length; k++) if (clash(box, list[k])) return false
    }
  }
  return true
}

function addToGrid(box: LabelBox): void {
  const x1 = cellOf(box.x + box.w + LABEL_GAP), y1 = cellOf(box.y + box.h + LABEL_GAP)
  for (let cx = cellOf(box.x - LABEL_GAP); cx <= x1; cx++) {
    for (let cy = cellOf(box.y - LABEL_GAP); cy <= y1; cy++) {
      const key = cellKey(cx, cy)
      let list = cells.get(key)
      if (!list) {
        list = []
        cells.set(key, list)
      }
      if (list.length === 0) usedLists.push(list)
      list.push(box)
    }
  }
}

const grow = (a: Float64Array) => {
  const b = new Float64Array(a.length * 2)
  b.set(a)
  return b
}

// The slide's best top so far, and how far it is from the target.
let bestY = Number.NaN
let bestGap = Infinity

/** Offer the clear stretch of tops [a, b]: its point nearest the target wins if nearer than the best so far. Ties keep the earlier, higher one. */
function offer(a: number, b: number, target: number): void {
  if (a > b) return
  const y = clamp(target, a, b)
  if (Math.abs(y - target) < bestGap) {
    bestY = y
    bestGap = Math.abs(y - target)
  }
}

/**
 * The top edge nearest `target`, between `lo` and `hi`, for a box of this size
 * at `x` that is clear of every placed label; NaN when the column has none.
 * Scans only the grid cells of that column between lo and hi.
 */
function slide(x: number, w: number, h: number, target: number, lo: number, hi: number): number {
  if (hi < lo) return Number.NaN
  // Each placed label in the column forbids the open band of tops (start, end).
  let bands = 0
  const x0 = cellOf(x - LABEL_GAP), x1 = cellOf(x + w + LABEL_GAP)
  const y0 = cellOf(lo - LABEL_GAP), y1 = cellOf(hi + h + LABEL_GAP)
  for (let cx = x0; cx <= x1; cx++) {
    for (let cy = y0; cy <= y1; cy++) {
      const list = cells.get(cellKey(cx, cy))
      if (!list) continue
      stats.comparisons += list.length
      for (let k = 0; k < list.length; k++) {
        const p = list[k]
        if (!(x < p.x + p.w + LABEL_GAP && p.x < x + w + LABEL_GAP)) continue
        // A box sits in every cell it touches; take it only in the first of those this scan visits.
        if (cx !== Math.max(cellOf(p.x - LABEL_GAP), x0) || cy !== Math.max(cellOf(p.y - LABEL_GAP), y0)) continue
        if (bands === bandStart.length) {
          bandStart = grow(bandStart)
          bandEnd = grow(bandEnd)
        }
        bandStart[bands] = p.y - h - LABEL_GAP
        bandEnd[bands] = p.y + p.h + LABEL_GAP
        // Insertion by start: a column holds a few dozen labels at most, and Array.sort would allocate.
        let at = bands
        while (at > 0 && bandStart[bandOrder[at - 1]] > bandStart[bands]) {
          bandOrder[at] = bandOrder[at - 1]
          at--
        }
        bandOrder[at] = bands
        bands++
      }
    }
  }
  // Walk the clear stretches between merged bands, top down.
  bestY = Number.NaN
  bestGap = Infinity
  let from = lo
  let k = 0
  while (k < bands) {
    let end = bandEnd[bandOrder[k]]
    const start = bandStart[bandOrder[k]]
    // Bands that touch merge, so the nudged edge of one never lands inside the next.
    while (k + 1 < bands && bandStart[bandOrder[k + 1]] < end + 2 * NUDGE) end = Math.max(end, bandEnd[bandOrder[++k]])
    offer(from, Math.min(hi, start - NUDGE), target)
    from = Math.max(from, end + NUDGE)
    k++
  }
  offer(from, hi, target)
  return bestY
}

function setBox(b: LabelBox, x: number, y: number, w: number, h: number): void {
  b.x = x
  b.y = y
  b.w = w
  b.h = h
}

/** Write the spots to try into spotBoxes, best first, and return how many. */
function fillSpots(n: DrawNode, w: number, h: number, v: Viewport | null, pinned: boolean): number {
  if (LABEL_STYLES[n.kind].pill) {
    // A pill on a word near the edge slides inward rather than being cut off.
    const pull = v !== null && (pinned || inView(n, v))
    const x = pull ? clamp(n.x - w / 2, EDGE, v!.width - EDGE - w) : n.x - w / 2
    const y = pull ? clamp(n.y - h / 2, EDGE, v!.height - EDGE - h) : n.y - h / 2
    setBox(spotBoxes[0], x, y, w, h)
    return 1
  }
  const off = Math.max(n.radius, 3) + BESIDE
  setBox(spotBoxes[0], n.x + off, n.y - h / 2, w, h)
  setBox(spotBoxes[1], n.x - off - w, n.y - h / 2, w, h)
  setBox(spotBoxes[2], n.x - w / 2, n.y - off - h, w, h)
  setBox(spotBoxes[3], n.x - w / 2, n.y + off, w, h)
  return 4
}

const wordTier = (n: DrawNode, hovered: boolean): number =>
  isCentre(n) ? TIER.centre : n.lit ? (n.kind === 'forest-endpoint' ? TIER.litEndpoint : TIER.lit)
    : n.selected ? TIER.selected : hovered ? TIER.hovered : TIER.word

/**
 * Rank every word whose label could be drawn into `order`, filling tierOf and
 * depthOf, and clear every word's box. Returns nothing: `order` is the result.
 */
function rankWords(nodes: readonly DrawNode[], hoverId: string | null, viewport: Viewport | null): void {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    n.labelBox = null
    const hovered = n.id === hoverId
    const tier = wordTier(n, hovered)
    // A word at zero opacity is not drawn, and a label at zero opacity is not seen
    // (a ghost's label shows in full while it has one), so neither takes a box.
    const unseen = !(n.opacity > 0) || !(n.ghost || n.labelOpacity > 0)
    if (!n.label || unseen || (n.ghost && !hovered && tier > LAST_MUST) || !placeable(n.x, n.y, viewport)) continue
    tierOf[i] = tier
    depthOf[i] = Number.isNaN(n.depth) ? Infinity : n.depth
    order.push(i)
  }
}

/** NaN fails both bounds, so a point with no position is never placeable. */
const placeable = (x: number, y: number, viewport: Viewport | null) =>
  viewport ? Number.isFinite(x) && Number.isFinite(y) : Math.abs(x) <= FAR && Math.abs(y) <= FAR

/**
 * Where a label of this size goes: the first of the `count` spots in spotBoxes
 * that is clear and on screen, or, for a label of a tier that must show, the
 * nearest clear space up or down the first spot's column. Null when it gives way.
 * `anchorInView` says whether the word (or point) the label belongs to is on screen.
 */
function findSpot(count: number, w: number, h: number, tier: number, viewport: Viewport | null, anchorInView: boolean): LabelBox | null {
  const pinned = tier === TIER.centre
  for (let k = 0; k < count; k++) {
    const b = spotBoxes[k]
    // The central pill is pinned inside the viewport already, unless the viewport is smaller than it.
    if (viewport && !pinned && !onScreen(b, viewport)) continue
    if (isClear(b)) return { x: b.x, y: b.y, w, h }
  }
  if (tier > LAST_MUST) return null
  const first = spotBoxes[0]
  let x: number
  let y: number
  if (viewport) {
    // Only a label whose word is in view slides there; one off screen gives way.
    if (!pinned && !anchorInView) return null
    x = clamp(first.x, EDGE, viewport.width - EDGE - w)
    const lo = EDGE
    const hi = viewport.height - EDGE - h
    y = slide(x, w, h, clamp(first.y, lo, hi), lo, hi)
  } else {
    x = first.x
    y = slide(x, w, h, first.y, first.y - SLIDE_REACH, first.y + SLIDE_REACH)
  }
  return Number.isNaN(y) ? null : { x, y, w, h }
}

/** Place one word's label, if it has room. */
function placeWord(n: DrawNode, tier: number, measure: MeasureText, viewport: Viewport | null): void {
  const style = LABEL_STYLES[n.kind]
  const ring = n.selected ? 2 * SELECT_RING : 0
  const w = (n.mark ? measure(n.mark, n.kind) + MARK_GAP : 0) + measure(n.label, n.kind) + 2 * style.padX + ring
  const h = style.height + ring
  const count = fillSpots(n, w, h, viewport, tier === TIER.centre)
  const box = findSpot(count, w, h, tier, viewport, viewport !== null && inView(n, viewport))
  if (!box) return
  n.labelBox = box
  addToGrid(box)
}

/**
 * Fill each word's `labelBox` with where its label is drawn, in CSS pixels, or
 * leave it null where the label gives way. A ghost is labelled only while it is
 * `hoverId`, unless it is central or lit. Mutates the frame's nodes only.
 */
export function placeLabels(frame: Frame, measure: MeasureText, hoverId: string | null = null, options: PlaceOptions = {}): void {
  const viewport = options.viewport ?? null
  const nodes = frame.nodes
  stats = options.stats ?? NO_STATS
  if (tierOf.length < nodes.length) {
    tierOf = new Uint8Array(nodes.length * 2)
    depthOf = new Float64Array(nodes.length * 2)
  }
  order.length = 0
  rankWords(nodes, hoverId, viewport)
  // Sort is stable, so ties keep frame order and equal frames place equally.
  order.sort(byRank)

  resetGrid()
  for (let o = 0; o < order.length; o++) placeWord(nodes[order[o]], tierOf[order[o]], measure, viewport)
}
