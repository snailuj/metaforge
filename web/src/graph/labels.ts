// Label placement: decides which labels are drawn this frame and where. It
// fills DrawNode.labelBox, which the canvas layer draws and the hit test reads,
// so a label is clicked where it is seen. It also places the grounds of each lit
// forest line (DrawEdge.labelBox and .labelRows), which take no clicks.
//
// The rule (Labels-Never-Overlap, as amended): no two drawn labels come closer
// than LABEL_GAP, and with a viewport every drawn label lies on screen. The
// central word's label is always drawn. Lit labels are drawn while there is
// free space for them; when there is none they give way, lit hops before lit
// endpoints, then farther before nearer. Any other label gives way whenever
// its spots are taken. The grounds of a lit line count as lit labels
// (Forest-Looks-The-Same) and rank after lit words, so they give way first.
//
// Labels are placed one at a time in rank order: the central word, lit
// endpoints, other lit words, the grounds of lit lines, the selected word, the
// hovered word, then the rest; nearer first within each. A label never moves
// for one ranked below it. The selected and hovered words rank above nearer
// plain words; the plan's Risks section does not list that.
//
// Each label tries a few spots by its word and takes the first that is clear
// and on screen. A pill sits on its word, pulled in from the viewport's edge
// while its word is in view (the central pill always is). A text label sits
// right, left, above or below its word. A central or lit label with no clear
// spot slides up or down its column to the nearest clear space: inside the
// viewport, or within SLIDE_REACH when there is none. If the column is full,
// a lit label gives way. Grounds hang below the point GROUND_AT along their
// line (frame.ts), as the old renderer hung them, then try above it and on it;
// a ground wider than GROUND.maxWidth wraps between words.
//
// A label whose spots lie far off screen is dropped before it reaches the
// grid: with a viewport, an off-screen spot is never placed; without one, a
// word beyond FAR is skipped. Past 2^53 a grid walk that adds 1 never ends.
//
// Size: a label's box is its style's size times the word's labelScale, which
// follows depth: larger as a word nears the camera, up to a ceiling that keeps
// it from crowding the view, smaller as it recedes, down to a floor where it
// may be too small to read but is still seen (labelScaleAt).
//
// Steady labels (Labels-Hold-Their-Place), with a LabelMemory handed in:
// without one, labels are placed afresh each frame, and as the view turns a
// label hops between its four spots and blinks in and out as nearer words pass.
// With one:
//   - A label that is shown keeps the spot it has. While that spot is clear it
//     stays, whatever else has come nearer; it never hops to another spot.
//   - A shown label outranks one that is not shown, so a newcomer never pushes
//     an incumbent out. Two shown labels that drift into each other: the
//     nearer keeps its place.
//   - A label that loses its spot eases out over the fade, drawn where it was,
//     and one that gains a spot eases in. A label easing out is not in the
//     grid, so for the length of a fade it may overlap another: the one
//     exception to Labels-Never-Overlap.
//   - A label returns only to a spot with APPEAR_MARGIN to spare, so two
//     labels at the edge of touching do not take turns.
//   - Central and lit labels, and grounds, are placed as before (they slide
//     rather than give way) and only ease in and out.
// placeLabels returns true while any label is easing, so the owner draws on.
//
// Cost: placed boxes go into a uniform grid of CELL pixels, so testing a spot
// looks only at labels in the cells it touches. Placed labels keep apart, so a
// cell holds a bounded number of them and a spot costs a bounded number of
// comparisons. A slide scans one column of cells, bounded by the viewport's
// height or by SLIDE_REACH, so it is bounded too. Placement is O(N) after an
// O(N log N) sort, piled or spread out, all lit or none; `stats` counts every
// box comparison, slides included.
// Allocation: one LabelBox per drawn label, which the frame keeps, and for each
// lit line its array of rows, with a string for each row a wrap made. The spots,
// sort keys, grid cell lists and slide bands are scratch kept between calls,
// so placeLabels is not re-entrant.

import type { DrawEdge, DrawNode, Frame, GroundAnchor, LabelBox, NodeKind } from './frame'

/** What a label belongs to: a kind of word, or the grounds along a lit line. */
export type LabelKind = NodeKind | 'ground'

/** Width of `text` in CSS pixels, drawn in the label font for `kind`. */
export type MeasureText = (text: string, kind: LabelKind) => number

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

/** The grounds along a lit line, as the old renderer's .mf-ground-label drew them. */
export const GROUND = {
  font: `italic 400 11px ${BODY}`,
  /** Height of a row: 11px text at a line height of 1.25. */
  row: 13.75,
  /** The widest a row of text grows before it wraps between words (max-width 7.5rem). */
  maxWidth: 120,
  /** The bar down the box's start edge. */
  bar: 2,
  padTop: 2,
  padBottom: 3,
  /** Space either side of the text, inside the box and the bar. */
  padX: 7,
} as const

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

/** How long a label takes to ease in, ms. */
export const LABEL_FADE_MS = 220
/** A label eases out this many times slower than it eases in, so a loss reads as a dissolve, not a blink. */
const FADE_OUT_SLOWER = 1.6
/** Extra clear space, CSS pixels, a label needs on every side to come back. */
const APPEAR_MARGIN = 5

/** How a label's size follows depth: the share of its style's size it may shrink or grow to. A pill keeps nearer to its own size, so the home word always reads. */
export const LABEL_SCALE = { floor: 0.4375, ceiling: 1.4375, pillFloor: 0.75, pillCeiling: 1.25 } as const

/** A label's size moves in steps of one part in this many of its style's size: about a pixel of a 15px font. */
export const LABEL_SCALE_STEPS = 16

/**
 * The size of a label at `depth`, as a share of its style's size: 1 at
 * `refDepth`, growing nearer and shrinking farther as perspective does, held
 * between the floor and the ceiling. With no usable depths it is 1.
 */
export function labelScaleAt(depth: number, refDepth: number | undefined, pill: boolean): number {
  if (!(refDepth !== undefined && refDepth > 0 && refDepth < Infinity) || !(depth > 0)) return 1
  const lo = pill ? LABEL_SCALE.pillFloor : LABEL_SCALE.floor
  const hi = pill ? LABEL_SCALE.pillCeiling : LABEL_SCALE.ceiling
  // In steps, so a turning view draws each font at a handful of sizes the browser can keep ready, not a new size per label per frame.
  return Math.min(hi, Math.max(lo, Math.round((refDepth / depth) * LABEL_SCALE_STEPS) / LABEL_SCALE_STEPS))
}

/** What placement remembers about one word's label between frames. */
interface Remembered {
  /** Which of its spots it holds. */
  spot: number
  /** Where its box sat from its word, so a label easing out is drawn where it was. */
  dx: number
  dy: number
  shown: boolean
  fade: number
  stamp: number
}

/** Kept by the owner between frames and handed to placeLabels (Labels-Hold-Their-Place). */
export interface LabelMemory {
  words: Map<string, Remembered>
  stamp: number
  /** When labels were last placed, on the clock of PlaceOptions.now; null before the first frame. */
  last: number | null
}

export const createLabelMemory = (): LabelMemory => ({ words: new Map(), stamp: 0, last: null })

/** Rank order for placement. Up to LAST_MUST a label slides rather than give way at once. A word whose label is not shown yet ranks after every one that is. */
const TIER = { centre: 0, litEndpoint: 1, lit: 2, ground: 3, selected: 4, hovered: 5, word: 6, newWord: 7 } as const
const LAST_MUST = TIER.ground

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
  /** Labels hold their place and ease in and out (see Steady labels in the header). */
  memory?: LabelMemory | null
  /** The time of this frame, ms, for the easing. Absent, each call counts as 16 ms after the last. */
  now?: number
  /** How long a label takes to ease in, ms; 0 shows and hides at once (reduced motion). Default LABEL_FADE_MS. */
  fadeMs?: number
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

const probe: LabelBox = { x: 0, y: 0, w: 0, h: 0 }

/** No placed label is closer than LABEL_GAP, plus `margin`, to this box. */
function isClear(box: LabelBox, margin = 0): boolean {
  if (margin > 0) {
    setBox(probe, box.x - margin, box.y - margin, box.w + 2 * margin, box.h + 2 * margin)
    box = probe
  }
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

const wordTier = (n: DrawNode, hovered: boolean, memory: LabelMemory | null): number =>
  isCentre(n) ? TIER.centre : n.lit ? (n.kind === 'forest-endpoint' ? TIER.litEndpoint : TIER.lit)
    : n.selected ? TIER.selected : hovered ? TIER.hovered
      : memory && !memory.words.get(n.id)?.shown ? TIER.newWord : TIER.word

/**
 * Rank every word whose label could be drawn into `order`, filling tierOf and
 * depthOf, and clear every word's box. Returns nothing: `order` is the result.
 */
function rankWords(nodes: readonly DrawNode[], hoverId: string | null, viewport: Viewport | null, memory: LabelMemory | null): void {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    n.labelBox = null
    const hovered = n.id === hoverId
    const tier = wordTier(n, hovered, memory)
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

/** Rank each lit line whose grounds could be drawn into `order`, after the `base` words, and clear every line's box. */
function rankGrounds(edges: readonly DrawEdge[], base: number, viewport: Viewport | null): void {
  for (let j = 0; j < edges.length; j++) {
    const e = edges[j]
    e.labelBox = null
    e.labelRows = null
    const at = e.groundAt
    if (!e.lit || !at || !e.label || e.label.length === 0 || !placeable(at.x, at.y, viewport)) continue
    tierOf[base + j] = TIER.ground
    depthOf[base + j] = Number.isNaN(at.depth) ? Infinity : at.depth
    order.push(base + j)
  }
}

/**
 * Write the grounds into `rows`, one row each, breaking a ground between words
 * where it is wider than GROUND.maxWidth; a single word wider than that keeps a
 * row to itself. Returns the widest row's width.
 */
function wrapGrounds(grounds: readonly string[], measure: MeasureText, rows: string[]): number {
  let widest = 0
  const keep = (row: string) => {
    rows.push(row)
    widest = Math.max(widest, measure(row, 'ground'))
  }
  for (const ground of grounds) {
    if (measure(ground, 'ground') <= GROUND.maxWidth) {
      keep(ground)
      continue
    }
    let row = ''
    for (const word of ground.split(/\s+/)) {
      if (!word) continue
      const longer = row ? `${row} ${word}` : word
      if (row && measure(longer, 'ground') > GROUND.maxWidth) {
        keep(row)
        row = word
      } else {
        row = longer
      }
    }
    if (row) keep(row)
  }
  return widest
}

/** Write the spots to try for grounds hanging from `at` into spotBoxes, best first, and return how many. */
function fillGroundSpots(at: GroundAnchor, w: number, h: number): number {
  // Below the anchor by half the box's height, as the old renderer hung it; then above, then on it.
  setBox(spotBoxes[0], at.x - w / 2, at.y + h / 2, w, h)
  setBox(spotBoxes[1], at.x - w / 2, at.y - 1.5 * h, w, h)
  setBox(spotBoxes[2], at.x - w / 2, at.y - h / 2, w, h)
  return 3
}

/** Place one lit line's grounds, if they have room. */
function placeGrounds(e: DrawEdge, measure: MeasureText, viewport: Viewport | null): void {
  const at = e.groundAt!
  const rows: string[] = []
  const w = wrapGrounds(e.label!, measure, rows) + 2 * GROUND.padX + GROUND.bar
  const h = rows.length * GROUND.row + GROUND.padTop + GROUND.padBottom
  const count = fillGroundSpots(at, w, h)
  const inViewNow = viewport !== null && at.x >= 0 && at.x <= viewport.width && at.y >= 0 && at.y <= viewport.height
  const box = findSpot(count, w, h, TIER.ground, viewport, inViewNow)
  if (!box) return
  e.labelBox = box
  e.labelRows = rows
  addToGrid(box)
}

// Which spot heldSpot chose.
let chosenSpot = 0

/**
 * Where a label that holds its place goes. One that is shown, or still easing
 * out, is offered only the spot it had; one that is gone may take any spot.
 * Coming back needs APPEAR_MARGIN to spare. Null when it gives way.
 */
function heldSpot(count: number, w: number, h: number, m: Remembered | undefined, viewport: Viewport | null): LabelBox | null {
  const from = m && (m.shown || m.fade > 0) ? Math.min(m.spot, count - 1) : 0
  const to = m && (m.shown || m.fade > 0) ? from : count - 1
  const margin = m?.shown ? 0 : APPEAR_MARGIN
  for (let k = from; k <= to; k++) {
    const b = spotBoxes[k]
    if (viewport && !onScreen(b, viewport)) continue
    if (isClear(b, margin)) {
      chosenSpot = k
      return { x: b.x, y: b.y, w, h }
    }
  }
  return null
}

/** How much a fade moves this frame, set by placeLabels: Infinity shows and hides at once. */
let fadeStep = 1
let firstFrame = false
let easing = false

/** Bring the word's memory up to date with this frame's placement, and return the box to draw: the placed one, or where the label eases out. */
function remember(n: DrawNode, box: LabelBox | null, w: number, h: number, memory: LabelMemory, held: boolean): LabelBox | null {
  let m = memory.words.get(n.id)
  if (!m) {
    // The first picture shows its labels at once; after that a new label eases in.
    m = { spot: 0, dx: 0, dy: 0, shown: false, fade: firstFrame && box ? 1 : 0, stamp: 0 }
    memory.words.set(n.id, m)
  }
  m.stamp = memory.stamp
  if (box) {
    m.shown = true
    if (held) m.spot = chosenSpot
    m.dx = box.x - n.x
    m.dy = box.y - n.y
    m.fade = Math.min(1, m.fade + fadeStep)
    if (m.fade < 1) easing = true
  } else {
    m.shown = false
    m.fade = Math.max(0, m.fade - fadeStep / FADE_OUT_SLOWER)
    if (m.fade > 0) {
      easing = true
      box = { x: n.x + m.dx, y: n.y + m.dy, w, h }
    }
  }
  n.labelFade = m.fade
  return box
}

/** Place one word's label, if it has room. */
function placeWord(n: DrawNode, tier: number, measure: MeasureText, viewport: Viewport | null, memory: LabelMemory | null): void {
  const style = LABEL_STYLES[n.kind]
  const ring = n.selected ? 2 * SELECT_RING : 0
  // Hand-built frames in older tests carry no scale.
  const scale = n.labelScale > 0 ? n.labelScale : 1
  const w = ((n.mark ? measure(n.mark, n.kind) + MARK_GAP : 0) + measure(n.label, n.kind) + 2 * style.padX + ring) * scale
  const h = (style.height + ring) * scale
  const count = fillSpots(n, w, h, viewport, tier === TIER.centre)
  const held = memory !== null && !style.pill && tier > LAST_MUST
  const placed = held
    ? heldSpot(count, w, h, memory.words.get(n.id), viewport)
    : findSpot(count, w, h, tier, viewport, viewport !== null && inView(n, viewport))
  if (placed) addToGrid(placed)
  n.labelBox = memory ? remember(n, placed, w, h, memory, held) : placed
}

/** Set this frame's fade step from the time since the last one, and stamp the memory for it. */
function startFrame(memory: LabelMemory, options: PlaceOptions): void {
  const now = options.now ?? (memory.last ?? 0) + 16
  const fadeMs = options.fadeMs ?? LABEL_FADE_MS
  firstFrame = memory.last === null
  fadeStep = fadeMs > 0 ? Math.max(0, now - (memory.last ?? now)) / fadeMs : Infinity
  memory.last = now
  memory.stamp++
}

/** A word that was not ranked this frame (hidden, filtered out, behind the viewer) is forgotten. */
function forgetUnranked(memory: LabelMemory): void {
  for (const [id, m] of memory.words) if (m.stamp !== memory.stamp) memory.words.delete(id)
}

/**
 * Fill each word's `labelBox` with where its label is drawn, in CSS pixels, or
 * leave it null where the label gives way; likewise each lit line's `labelBox`
 * and `labelRows` for its grounds. A ghost is labelled only while it is
 * `hoverId`, unless it is central or lit. Mutates the frame's nodes and edges,
 * and the memory when one is given. Returns true while a label is easing in or
 * out, which only happens with a memory: the owner should draw another frame.
 */
export function placeLabels(frame: Frame, measure: MeasureText, hoverId: string | null = null, options: PlaceOptions = {}): boolean {
  const viewport = options.viewport ?? null
  const memory = options.memory ?? null
  easing = false
  if (memory) startFrame(memory, options)
  const { nodes, edges } = frame
  stats = options.stats ?? NO_STATS
  // Words take ranks 0 to N - 1 and lines follow, so one order holds both.
  const size = nodes.length + edges.length
  if (tierOf.length < size) {
    tierOf = new Uint8Array(size * 2)
    depthOf = new Float64Array(size * 2)
  }
  order.length = 0
  rankWords(nodes, hoverId, viewport, memory)
  rankGrounds(edges, nodes.length, viewport)
  // Sort is stable, so ties keep frame order and equal frames place equally.
  order.sort(byRank)

  resetGrid()
  for (let o = 0; o < order.length; o++) {
    const i = order[o]
    if (i < nodes.length) placeWord(nodes[i], tierOf[i], measure, viewport, memory)
    else placeGrounds(edges[i - nodes.length], measure, viewport)
  }
  if (memory) forgetUnranked(memory)
  return easing
}
