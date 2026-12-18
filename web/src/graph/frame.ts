// The frame: everything a layer needs to draw one picture, and nothing else.
// buildFrame is pure. Layers (canvas now, WebGL later) and the hit test all read
// the same frame, so they cannot disagree about where a word is or how it looks.
//
// What each accessor of the 3d-force-graph element, which this frame replaced
// (git history before the canvas switch), became:
//   nodeVisibility / linkVisibility      -> which nodes and edges are in the frame at all
//   nodeColor (rgba string)              -> DrawNode.colour (hex) and DrawNode.opacity
//   nodeOpacity(0.9)                     -> folded into DrawNode.opacity
//   nodeVal, nodeRelSize(0.5)            -> DrawNode.radius, after perspective, never below MIN_MARK_RADIUS
//   nodeThreeObject (DOM label)          -> DrawNode.label, .mark, .labelOpacity, .lit, .selected, .pending, .fading, .ghost
//   .label-hovered on a ghost's label    -> DrawNode.labelOpacity 1 for FrameInput.hoverId
//   linkColor (rgba string)              -> DrawEdge.colour (hex) and DrawEdge.opacity
//   linkOpacity(0.6)                     -> folded into DrawEdge.opacity
//   linkWidth                            -> DrawEdge.width (the accessor's number, now flat CSS pixels)
//   linkDirectionalParticles / Speed     -> DrawEdge.particles / .particleSpeed (per millisecond; the library's is per 60 Hz frame) and .particleAt
//   linkDirectionalArrowLength           -> DrawEdge.arrow (likewise flat CSS pixels)
//   linkThreeObject (ground label)       -> DrawEdge.label (the grounds, one row each) and .groundAt (where they hang)
//   the flicker map behind linkColor     -> DrawEdge.flicker
//   emitParticle on a new flicker spell  -> DrawEdge.sparks
//   forestLit / emphasis()               -> DrawNode.lit, DrawEdge.lit and the dimming of both
//
// Link ends: a line is listed when both words pass the filters and at least one
// end is in front of the near plane. It is cut there (DrawEdge.x1..y2), so a line
// to a word the camera has flown past still reaches the edge of the view, as the
// old WebGL renderer drew it. `a` or `b` is -1 for an end that is not a drawn word.
//
// Units: the old renderer's linkWidth and arrow length were world units, scaled
// by perspective. DrawEdge.width and .arrow are flat CSS pixels with the same
// numbers, unscaled; the canvas layer owns any perspective scaling.
//
// Cost per frame: one pass over the words (a projection each), a sort of the
// drawn words by depth, then one pass over the links. That is O(N log N + L) time.
// A label's size follows its word's depth (DrawNode.labelScale), so near words
// read larger and far ones smaller; the layer and label placement both read it.
// Allocation per frame: one DrawNode per drawn word, one DrawEdge per drawn link
// (and an anchor for the grounds of each lit one),
// the array that holds and sorts the words, an Int32Array and a Uint8Array of the
// layout's size, and a few small closures and scratch objects. Ghost levels and
// flicker keys are remembered, not rebuilt. At about 1,000 words and 1,500 links
// that is a few thousand small objects, which the engine reclaims young.

import type { GraphLink, GraphNode, MetaphorLinkInfo, Rarity, RelationType } from './types'
import { projector, segmentProjector, type Camera, type Projected, type Segment } from './camera'
import { resolveEndpoint } from './transform'
import { ghostAlphas as computeGhostAlphas } from './ghost-fade'
import { FOREST_FADE_MS, type ForestNodeInfo } from './forest'
import { NODE_COLOURS, RARITY_COLOURS, DEFAULT_NODE_COLOUR, FOREST_COLOURS, labelColour, readableOpacity } from './colours'
import { flickerKey } from './flicker'
import { LABEL_STYLES, labelScaleAt } from './labels'
import { bloomAt } from './bloom'

export type GlowMethod = 'full' | 'sprite' | 'off'

/** What a word is, which decides how a layer draws it. */
export type NodeKind = 'central' | Rarity | 'forest-source' | 'forest-endpoint' | 'forest-hop'

export interface DrawNode {
  id: string
  /** Where the word sits in the layout's position array. */
  index: number
  /** CSS pixels from the viewport's top left. */
  x: number
  y: number
  /** Distance along the view direction; larger is farther. */
  depth: number
  /** CSS pixels, after perspective. */
  radius: number
  kind: NodeKind
  label: string
  /** A hex colour; the transparency is in `opacity`. */
  colour: string
  opacity: number
  /** On a lit path: draw brighter and keep its label above the others. */
  lit: boolean
  /** Glimpsed but not opened: faint, with its label only on hover. */
  ghost: boolean
  /** The forest word the panel has selected: draw the selection ring. */
  selected: boolean
  /** A tap or click is waiting out the double-click window on this word: draw the pressed ring. */
  pressed: boolean
  /** Streamed and not yet judged. */
  pending: boolean
  /** Streamed and no path uses it any more; `opacity` already carries the fade. */
  fading: boolean
  /** A mark after the label, such as the live star on an endpoint. */
  mark?: string
  /** Opacity of the label alone: ghosts and receded words fade it separately. Layers draw the label at this, times `labelFade`. */
  labelOpacity: number
  /** The word the graph is built around: a layer draws the home crown over its label. */
  home: boolean
  /** The word's own words are being fetched (FrameInput.loadingIds): a layer draws the loading ring round it. */
  loading: boolean
  /** How large the label is drawn, as a share of its style's size: nearer is larger, between a floor and a ceiling (labels.ts, labelScaleAt). */
  labelScale: number
  /** How far the label has eased in, 0 to 1. buildFrame gives 1; label placement with a memory eases it (labels.ts). */
  labelFade: number
  /**
   * Where the label is drawn, in CSS pixels from the viewport's top left, or
   * null when it is hidden. buildFrame leaves it null; label placement fills it,
   * so the canvas and the hit test read the same box.
   */
  labelBox: LabelBox | null
}

export interface LabelBox {
  x: number
  y: number
  w: number
  h: number
}

export interface DrawEdge {
  /** Indexes into `Frame.nodes`, or -1 when that end is not a drawn word (it is behind the near plane). At least one is 0 or more. */
  a: number
  b: number
  /** Index into `FrameInput.links` of the link this line draws. For the component, which answers a hit on the line; a layer never reads it. */
  link: number
  /**
   * The line's two ends in CSS pixels from the viewport's top left, already
   * cut at the near plane. Draw from these, not from the nodes: an end behind
   * the viewer has no node but the line still reaches the edge of the view.
   */
  x1: number
  y1: number
  x2: number
  y2: number
  /** A hex colour; the transparency is in `opacity`. */
  colour: string
  opacity: number
  /** Flat CSS pixels, not scaled by perspective. */
  width: number
  /** The shared qualities written along a forest link, one row each. */
  label?: readonly string[]
  /**
   * Where a lit line's grounds hang from: the point GROUND_AT along its link from
   * the source word, on screen. Null on any other line, and when that point is
   * behind the viewer.
   */
  groundAt?: GroundAnchor | null
  /** Where the grounds are drawn, in CSS pixels, or null when they are hidden. buildFrame leaves it null; label placement fills it. */
  labelBox?: LabelBox | null
  /** The grounds as drawn in `labelBox`, one string per row, wrapped to its width. Filled with `labelBox`. */
  labelRows?: readonly string[] | null
  lit: boolean
  /** Arrowhead length toward `b`, flat CSS pixels, not scaled by perspective; 0 for none. */
  arrow: number
  /** Dots along the line from `a` to `b`; 0 for none. */
  particles: number
  /** Share of the line each dot travels per millisecond now; 0 holds them still. The owner reads it to know the picture moves. */
  particleSpeed: number
  /** How far the dots have run, as a share of the line: dot k of n sits at (k + 0.5) / n plus this, wrapped. Absent or 0 for evenly spaced dots. */
  particleAt?: number
  /** Current brightness, 0 to 1, of a link still being judged: multiply it into `opacity`. Absent on every other link. */
  flicker?: number
  /** Single sparks the flicker threw along a link still being judged, as the share of the line each has run from `a` toward `b`, 0 to 1. Absent when none is in flight. */
  sparks?: number[]
}

/** A point on screen, CSS pixels from the viewport's top left, with its distance along the view direction. */
export interface GroundAnchor {
  x: number
  y: number
  depth: number
}

export interface Frame {
  time: number
  /** Far to near, so a layer paints them in order. */
  nodes: DrawNode[]
  edges: DrawEdge[]
  glow: GlowMethod
  /** Draw nothing that moves by itself: the loading ring stands still. Absent means motion is fine. */
  reducedMotion?: boolean
}

/** Draws a frame and nothing else: it never reads graph state, runs physics or answers clicks. */
export interface Layer {
  mount(host: HTMLElement): void
  resize(width: number, height: number, pixelRatio: number): void
  draw(frame: Frame): void
  destroy(): void
}

/** The part of the layout a frame reads (see layout.ts). */
export interface LayoutView {
  positions(): Float32Array
  indexOf(id: string): number
  readonly size: number
}

export interface FrameFilters {
  hiddenRarities: ReadonlySet<Rarity>
  hiddenRelations: ReadonlySet<RelationType>
  /** What the source reaches through shown relations; null means everything. */
  reach: ReadonlySet<string> | null
}

export interface FrameInput {
  nodes: readonly GraphNode[]
  links: readonly GraphLink[]
  layout: LayoutView
  filters: FrameFilters
  camera: Camera
  /** The clock the forest's `fadeUntil` marks are on (performance.now()). */
  time: number
  glow?: GlowMethod
  /** The forest in force, by graph node id; null or absent while it is hidden or there is none. */
  forest?: ReadonlyMap<string, ForestNodeInfo> | null
  /** Path keys to light; null or empty lights nothing. */
  lit?: ReadonlySet<string> | null
  /** Forest id of the selected word. */
  selectedForestId?: string | null
  /** How far each ghost has faded in, 0 to 1, by node id. */
  ghostFades?: ReadonlyMap<string, number>
  /** Current brightness of each link still being judged, by `flickerKey`. */
  flicker?: ReadonlyMap<string, number>
  /** When each spark the flicker threw was thrown, on the `time` clock, by `flickerKey`. Each runs its line once, in SPARK_MS. */
  sparks?: ReadonlyMap<string, readonly number[]>
  /** The clock the dots on forest lines run on, ms (motionRun): it keeps pace with `time` while forest motion runs, slows as it settles and stops once settled. Absent means `time`. */
  motionTime?: number
  /** How fast `motionTime` runs now, 0 to 1 (motionRate): 0 once forest motion has settled, which holds every dot still. Absent means 1. */
  motionRate?: number
  reducedMotion?: boolean
  /** The word a tap or click is waiting on (the double-click window); null or absent for none. */
  pressedId?: string | null
  /** The word under the pointer, which placeLabels is given too: a ghost's label shows in full while hovered. */
  hoverId?: string | null
  /** Words whose own words are being fetched; null or absent for none. */
  loadingIds?: ReadonlySet<string> | null
  /** The depth at which a label is drawn at its style's own size. Absent, every label is. */
  labelDepth?: number
  /** When each word new to the graph starts to bloom, on the `time` clock, by node id (bloom.ts). A word with none is drawn in full. */
  blooms?: ReadonlyMap<string, number> | null
}

/** The smallest radius a word is drawn at, in CSS pixels. Applied here, not in a
 *  layer, so the hit test sees the same extent the layer paints. */
export const MIN_MARK_RADIUS = 2

/** Names a forest link in `FrameInput.flicker`; one key for both renderers. */
export { flickerKey }

/** Where a lit line's grounds hang from, as a share of its link from the source word (the old renderer's GROUND_LABEL_AT). */
export const GROUND_AT = 0.36

// The old renderer's constants, so the picture does not change in the switch.
const NODE_REL_SIZE = 0.5
const NODE_OPACITY = 0.9
const LINK_OPACITY = 0.6
const FOREST_NODE_VAL = { endpoint: 18, hop: 1.5 } as const
const LABEL_PENDING = 0.75
const LIVE_MARK = '✦'
// The library adds 0.0045 of the line per render frame (three-forcegraph updatePhotons), taken at 60 frames a second.
const PARTICLE_SPEED = 0.0045 * 60 / 1000
/** How long a thrown spark takes to run its line once, ms: the old renderer's emitParticle at the line's spark speed. */
export const SPARK_MS = 1 / PARTICLE_SPEED
const STILL_DOTS = 6
const ARROW_LENGTH = 3.5

/** How long forest motion runs at full speed after the last change, ms. */
export const MOTION_QUIET_MS = 6000
/** How long the dots then take to ease to a stop, ms. */
export const MOTION_EASE_MS = 1200

/** How far through the ease forest motion is `t` ms after the last change: 0 until the quiet window ends, 1 once it has settled. */
const easeShare = (t: number) => Math.min(1, Math.max(0, (t - MOTION_QUIET_MS) / MOTION_EASE_MS))

/**
 * How fast forest motion runs `t` ms after the last change, 0 to 1: full
 * through the quiet window, then a cosine ease that starts and ends with no
 * jolt, then still. Before the change (t < 0) it is full.
 */
export function motionRate(t: number): number {
  return (1 + Math.cos(Math.PI * easeShare(t))) / 2
}

/**
 * How far forest motion has run `t` ms after the last change, in ms at full
 * speed: the sum of motionRate up to `t`, so a clock moved by the difference
 * between two readings never jumps.
 */
export function motionRun(t: number): number {
  const u = easeShare(t)
  if (u === 0) return t
  return MOTION_QUIET_MS + (MOTION_EASE_MS * (u + Math.sin(Math.PI * u) / Math.PI)) / 2
}

type Emphasis = 'lit' | 'dim' | 'normal'
type Fade = 'recede' | 'dim' | 'lit' | null
type Projector = ReturnType<typeof projector>

/** Whether the filters let a word into the frame. The component reads it too, to frame what is shown. */
export function isVisible(node: GraphNode, info: ForestNodeInfo | undefined, forestOn: boolean, filters: FrameFilters): boolean {
  if (node.relationType === 'metaphor') return forestOn
  if (node.relationType === 'central' || info) return true
  if (filters.reach && !filters.reach.has(node.id)) return false
  return !filters.hiddenRarities.has(node.rarity ?? 'unusual')
}

// Fades move in steps of 0.05 (ghost-fade.ts), so only about 21 levels ever occur.
// Remembering them keeps a ghost from costing an object per frame. The cap is for
// unstepped input.
type GhostLevels = ReturnType<typeof computeGhostAlphas>
const ghostLevels = new Map<number, GhostLevels>()
function ghostAlphas(fade: number): GhostLevels {
  let levels = ghostLevels.get(fade)
  if (levels === undefined) {
    levels = computeGhostAlphas(fade)
    if (ghostLevels.size < 64) ghostLevels.set(fade, levels)
  }
  return levels
}

const round2 = (v: number) => Math.round(v * 100) / 100
const round3 = (v: number) => Math.round(v * 1000) / 1000

/** What one build reads for every word and line. */
interface Scene {
  input: FrameInput
  forest: ReadonlyMap<string, ForestNodeInfo> | null
  /** Null when nothing is lit. */
  litSet: ReadonlySet<string> | null
  reducedMotion: boolean
  /** The dots' speed now, and how far they have run as a share of a line (FrameInput.motionRate and .motionTime). */
  dotSpeed: number
  dotsAt: number
}

function sceneOf(input: FrameInput): Scene {
  const run = (input.motionTime ?? input.time) * PARTICLE_SPEED
  return {
    input,
    forest: input.forest ?? null,
    litSet: input.lit && input.lit.size > 0 ? input.lit : null,
    reducedMotion: input.reducedMotion ?? false,
    dotSpeed: PARTICLE_SPEED * (input.motionRate ?? 1),
    dotsAt: run - Math.floor(run),
  }
}

/** Share of a dropped mark's fade still to run at `time`: 1 when it starts, 0 when it is gone. */
const fadeLeft = (time: number, until: number | undefined) => Math.min(1, Math.max(0, ((until ?? 0) - time) / FOREST_FADE_MS))
const emphasisOf = (litSet: ReadonlySet<string> | null, pathKeys: readonly string[]): Emphasis =>
  (!litSet ? 'normal' : pathKeys.some(k => litSet.has(k)) ? 'lit' : 'dim')

/** A word's look. One object, filled for each word in turn, so a word costs no extra object. */
interface WordLook {
  colour: string
  alpha: number
  kind: NodeKind
  fade: Fade
}
const wordLook: WordLook = { colour: DEFAULT_NODE_COLOUR, alpha: 1, kind: 'common', fade: null }

/** The forest's look for a word, over the thesaurus look already in `look`. */
function forestWordLook(info: ForestNodeInfo | undefined, central: boolean, s: Scene, look: WordLook): void {
  if (!info) {
    look.alpha = round2((s.litSet ? 0.18 : 0.55) * look.alpha)
    if (!central) look.fade = s.litSet ? 'dim' : 'recede'
    return
  }
  if (info.role === 'source') {
    look.colour = NODE_COLOURS.central
    look.alpha = 1
    look.kind = 'forest-source'
    return
  }
  const endpoint = info.role === 'endpoint'
  look.colour = endpoint ? FOREST_COLOURS.endpoint : FOREST_COLOURS.hop
  look.kind = endpoint ? 'forest-endpoint' : 'forest-hop'
  const e = emphasisOf(s.litSet, info.pathKeys)
  look.alpha = info.stream === 'fading' ? round2(fadeLeft(s.input.time, info.fadeUntil)) : info.stream === 'pending' ? 0.7 : e === 'dim' ? 0.22 : 1
  look.fade = e === 'normal' ? null : e
}

/**
 * A label's strength off the lit path ('dim') or behind a shown forest
 * ('recede'). Dimmed, it is the faintest its colour still reads against its
 * halo and the stage (readableOpacity); receded, halfway from there to full, so lighting a
 * path still dims it further.
 */
function fadedLabel(fade: 'recede' | 'dim', look: WordLook): number {
  const floor = readableOpacity(labelColour(look.kind, look.colour, false))
  return fade === 'dim' ? floor : (1 + floor) / 2
}

/**
 * The old renderer's cascade, strongest first: a hovered ghost shows in full
 * (an !important rule); a dropped word runs its fade (an animation); a ghost
 * keeps its own fade (an inline style, which beat the stylesheet's 0.75); an
 * unjudged label sits at 0.75 over any dimming; then the forest's recede or dim.
 */
function labelOpacityOf(node: GraphNode, info: ForestNodeInfo | undefined, look: WordLook, ghostLabel: number, s: Scene): number {
  if (node.ghost && node.id === (s.input.hoverId ?? null)) return 1
  if (info?.stream === 'fading') return round3(fadeLeft(s.input.time, info.fadeUntil))
  if (info?.stream === 'pending' && !node.ghost) return LABEL_PENDING
  const fade = look.fade
  return round3(ghostLabel * (fade === 'recede' || fade === 'dim' ? fadedLabel(fade, look) : 1))
}

/** The thesaurus look of a word: its rarity's colour, or gold for the central word, faded if it is a ghost. */
function thesaurusLook(node: GraphNode, central: boolean, ghostAlpha: GhostLevels | null, look: WordLook): void {
  const rarity = node.rarity ?? 'unusual'
  look.colour = central ? NODE_COLOURS.central : RARITY_COLOURS[rarity] ?? DEFAULT_NODE_COLOUR
  look.alpha = ghostAlpha?.node ?? 1
  look.kind = central ? 'central' : rarity
  look.fade = null
}

/** The word as drawn, or null when it is behind the viewer or has no real position. */
function drawWord(node: GraphNode, i: number, info: ForestNodeInfo | undefined, s: Scene, project: Projector, pos: Float32Array, at: Projected): DrawNode | null {
  const role = info?.role
  const val = role === 'endpoint' || role === 'hop' ? FOREST_NODE_VAL[role] : node.val
  if (!project(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2], NODE_REL_SIZE * Math.cbrt(val), at)) return null
  const central = node.relationType === 'central'
  const ghostAlpha = node.ghost ? ghostAlphas(s.input.ghostFades?.get(node.id) ?? 0) : null
  const look = wordLook
  thesaurusLook(node, central, ghostAlpha, look)
  if (s.forest) forestWordLook(info, central, s, look)
  // Scaled after the floor, so a new word grows from nothing; pick reads the same radius.
  const bloom = bloomAt(s.input.blooms?.get(node.id), s.input.time, s.reducedMotion)
  const selectedId = s.input.selectedForestId
  return {
    id: node.id,
    index: i,
    x: at.x,
    y: at.y,
    depth: at.depth,
    radius: Math.max(at.radius, MIN_MARK_RADIUS) * bloom.scale,
    kind: look.kind,
    label: node.word,
    colour: look.colour,
    opacity: look.alpha * NODE_OPACITY * bloom.alpha,
    lit: look.fade === 'lit',
    ghost: !!node.ghost,
    selected: !!selectedId && info?.forestId === selectedId,
    pressed: node.id === (s.input.pressedId ?? null),
    pending: info?.stream === 'pending',
    fading: info?.stream === 'fading',
    mark: role === 'endpoint' && info!.live ? LIVE_MARK : undefined,
    labelOpacity: labelOpacityOf(node, info, look, ghostAlpha?.label ?? 1, s) * bloom.label,
    home: central,
    loading: s.input.loadingIds?.has(node.id) ?? false,
    labelScale: labelScaleAt(at.depth, s.input.labelDepth, LABEL_STYLES[look.kind].pill),
    labelFade: 1,
    labelBox: null,
  }
}

/** A line's look. One object, filled for each line in turn. */
interface LineLook {
  colour: string
  alpha: number
  width: number
  particles: number
  particleSpeed: number
  particleAt: number
  flicker: number | undefined
  emphasis: Emphasis
}
const lineLook: LineLook = { colour: DEFAULT_NODE_COLOUR, alpha: 0.15, width: 1, particles: 0, particleSpeed: 0, particleAt: 0, flicker: undefined, emphasis: 'normal' }

/** The look of a forest line: lit, dimmed, unjudged (flickering), dropped (fading) or kept. */
function forestLineLook(link: GraphLink, m: MetaphorLinkInfo, s: Scene, look: LineLook): void {
  const e = emphasisOf(s.litSet, m.pathKeys)
  look.emphasis = e
  look.width = e === 'lit' ? 2.4 : 1.1
  look.colour = FOREST_COLOURS.branch
  if (m.stream === 'pending') {
    if (s.reducedMotion) {
      look.alpha = 0.45
      look.particles = STILL_DOTS
      look.particleSpeed = 0
      look.particleAt = 0
    } else {
      look.colour = FOREST_COLOURS.spark
      look.alpha = 1
      look.flicker = s.input.flicker?.get(flickerKey(link)) ?? 1
    }
  } else if (m.stream === 'fading') {
    look.alpha = round2(0.85 * fadeLeft(s.input.time, m.fadeUntil))
  } else {
    look.alpha = e === 'lit' ? 1 : e === 'dim' ? 0.16 : 0.85
    if (e === 'lit') look.colour = FOREST_COLOURS.spark
    look.particles = s.reducedMotion ? 0 : e === 'lit' ? 4 : e === 'dim' ? 0 : 2
  }
}

function lineLookOf(link: GraphLink, sourceId: string, targetId: string, s: Scene, look: LineLook): void {
  look.colour = DEFAULT_NODE_COLOUR
  look.alpha = 0.15
  look.width = 1
  look.particles = 0
  look.particleSpeed = s.dotSpeed
  look.particleAt = s.dotsAt
  look.flicker = undefined
  look.emphasis = 'normal'
  const m = link.metaphor
  if (m) {
    forestLineLook(link, m, s, look)
    return
  }
  const fades = s.input.ghostFades
  if (s.forest) look.alpha = link.ghost || s.litSet ? 0.03 : 0.05
  else if (link.ghost) look.alpha = ghostAlphas(Math.max(fades?.get(sourceId) ?? -1, fades?.get(targetId) ?? -1, 0)).edge
  if (link.ghost) look.width = 0.3
}

/**
 * How far a line has bloomed in, 0 to 1: as far as the less grown of its two
 * words (Words-Bloom-In), so lines grow in with their words instead of all at once.
 */
function lineBloom(sourceId: string, targetId: string, s: Scene): number {
  const blooms = s.input.blooms
  if (!blooms || blooms.size === 0) return 1
  // bloomAt fills one shared object: read the first share before the second call.
  const a = bloomAt(blooms.get(sourceId), s.input.time, s.reducedMotion).alpha
  return Math.min(a, bloomAt(blooms.get(targetId), s.input.time, s.reducedMotion).alpha)
}

/** Everything a line needs from the build that is not the line itself. */
interface LineContext {
  s: Scene
  project: Projector
  /** Scratch for the grounds' anchor. */
  at: Projected
  layout: LayoutView
  pos: Float32Array
  allowed: Uint8Array
  slot: Int32Array
  cut: ReturnType<typeof segmentProjector>
  seg: Segment
}

/** The sparks in flight along an unjudged line, or undefined for none. Reduced motion throws none. */
function sparksAlong(link: GraphLink, s: Scene): number[] | undefined {
  if (link.metaphor?.stream !== 'pending' || s.reducedMotion) return undefined
  const thrown = s.input.sparks?.get(flickerKey(link))
  if (!thrown || thrown.length === 0) return undefined
  const out: number[] = []
  for (const t0 of thrown) {
    const run = (s.input.time - t0) * PARTICLE_SPEED
    if (run >= 0 && run < 1) out.push(run)
  }
  return out
}

/** Where a lit line's grounds hang from, or null when the point is behind the viewer. */
function groundAnchor(a: number, b: number, c: LineContext): GroundAnchor | null {
  const { pos, at } = c
  const x = pos[3 * a] + (pos[3 * b] - pos[3 * a]) * GROUND_AT
  const y = pos[3 * a + 1] + (pos[3 * b + 1] - pos[3 * a + 1]) * GROUND_AT
  const z = pos[3 * a + 2] + (pos[3 * b + 2] - pos[3 * a + 2]) * GROUND_AT
  return c.project(x, y, z, 0, at) ? { x: at.x, y: at.y, depth: at.depth } : null
}

/** The line as drawn, or null when the filters hide it or no part of it is in front of the viewer. */
function drawLine(link: GraphLink, li: number, c: LineContext): DrawEdge | null {
  const { s, pos, seg } = c
  const m = link.metaphor
  if (m ? s.forest === null : s.input.filters.hiddenRelations.has(link.relationType)) return null
  const sourceId = resolveEndpoint(link.source)
  const targetId = resolveEndpoint(link.target)
  const a = c.layout.indexOf(sourceId)
  const b = c.layout.indexOf(targetId)
  if (a < 0 || b < 0 || !c.allowed[a] || !c.allowed[b]) return null
  if (!c.cut(pos[3 * a], pos[3 * a + 1], pos[3 * a + 2], pos[3 * b], pos[3 * b + 1], pos[3 * b + 2], seg)) return null

  const look = lineLook
  lineLookOf(link, sourceId, targetId, s, look)
  const lit = look.emphasis === 'lit'
  return {
    a: c.slot[a],
    b: c.slot[b],
    link: li,
    x1: seg.x1,
    y1: seg.y1,
    x2: seg.x2,
    y2: seg.y2,
    colour: look.colour,
    opacity: look.alpha * LINK_OPACITY * lineBloom(sourceId, targetId, s),
    width: look.width,
    label: m?.grounds,
    groundAt: lit && m!.grounds.length > 0 ? groundAnchor(a, b, c) : null,
    labelBox: null,
    labelRows: null,
    lit,
    arrow: s.reducedMotion && m ? ARROW_LENGTH : 0,
    particles: look.particles,
    particleSpeed: look.particleSpeed,
    particleAt: look.particleAt,
    flicker: look.flicker,
    sparks: sparksAlong(link, s),
  }
}

export function buildFrame(input: FrameInput): Frame {
  const { nodes, links, layout, filters, camera, time } = input
  const s = sceneOf(input)
  const forest = s.forest

  const project = projector(camera)
  const pos = layout.positions()
  const scratch: Projected = { x: 0, y: 0, depth: 0, radius: 0 }
  const drawn: DrawNode[] = []
  // Words the filters allow, by layout index, drawn or not: a line to a word behind the viewer still counts.
  const allowed = new Uint8Array(layout.size)
  for (const node of nodes) {
    const info = forest?.get(node.id)
    if (!isVisible(node, info, forest !== null, filters)) continue
    const i = layout.indexOf(node.id)
    if (i < 0) continue
    allowed[i] = 1
    const word = drawWord(node, i, info, s, project, pos, scratch)
    if (word) drawn.push(word)
  }
  drawn.sort((p, q) => q.depth - p.depth)

  // Layout index to frame index, so a line finds its two words without a lookup by name.
  const slot = new Int32Array(layout.size).fill(-1)
  for (let k = 0; k < drawn.length; k++) slot[drawn[k].index] = k
  const c: LineContext = {
    s, project, at: { x: 0, y: 0, depth: 0, radius: 0 }, layout, pos, allowed, slot, cut: segmentProjector(camera), seg: { x1: 0, y1: 0, x2: 0, y2: 0 },
  }
  const edges: DrawEdge[] = []
  for (let li = 0; li < links.length; li++) {
    const line = drawLine(links[li], li, c)
    if (line) edges.push(line)
  }
  return { time, nodes: drawn, edges, glow: input.glow ?? 'full', reducedMotion: s.reducedMotion }
}
