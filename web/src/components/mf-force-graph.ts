// The graph drawn on a 2D canvas, on the parts in web/src/graph: the properties
// below, focusNode and five events. It replaced the 3d-force-graph element of the
// same tag (docs/plans/2026-11-19-canvas-graph-switch.md).
//
// Each frame: the layout steps, the keys move the camera, any turn still owed
// from a drag is paid out (coast.ts), a framing in force re-aims the camera's
// glide at where its words are now, the camera advances, then buildFrame,
// placeLabels with the viewport and the label memory, and layer.draw. Clicks
// and hovers are answered by pick and pickEdge against the last frame drawn.
//
// Rest when settled: an animation frame is asked for only while something moves
// (the layout ticks, the camera glides, a drag's turn is still being paid out, a
// direction key is held, a fade runs, a label eases in or out, a word new to the
// graph blooms in (Words-Bloom-In, bloom.ts), a word shows its loading ring, or
// forest motion runs). Otherwise a change asks for one frame and the canvas
// rests. An unjudged link's flicker changes only when a spell ends, so a timer
// wakes the loop then, for one frame. A pointer move is picked against the last
// frame and draws only on a change.
//
// Forest motion (the dots on judged forest lines, and the sparks a new flicker
// spell may throw, as the old renderer's emitParticle did) runs for
// MOTION_QUIET_MS after the last change, then settles, so a phone can rest.
//   MOVING   the dots run at full speed; a new spell may throw a spark, which runs
//            its line once (SPARK_MS).
//   EASING   the quiet window is over: the dots slow to a stop over MOTION_EASE_MS
//            (frame.ts, motionRate); no new spark is thrown; one in flight runs on.
//   SETTLED  the dots stay where they stopped. The loop rests once the last spark
//            lands; an unjudged link's flicker still draws one frame a spell.
//   any + change -> MOVING at full speed, the quiet window restarted. A change is
//            the forest shown or hidden, the graph (new forest lines), the lit
//            paths, the selection, the hovered word or line, or the camera.
//            Logged when it wakes EASING or SETTLED.
//   MOVING + MOTION_QUIET_MS with no change -> EASING.
//   EASING + MOTION_EASE_MS with no change  -> SETTLED. Logged.
//   SETTLED + flicker spell ends -> SETTLED: one frame, the dots unmoved, no spark.
//   any + any other redraw, or a pointer move that changes no hover -> unchanged.
//   Reduced motion has no forest motion: judged lines draw no dots, unjudged ones
//   draw still dots, and no spark is thrown.
//   any + reduced motion turned on or off -> unchanged until the next setup, which
//            reads it once. Harmless while SETTLED: no frame is asked for and the
//            dots stay still. Added back, on: no dots on judged lines, the loop
//            rests; off: the new camera wakes it -> MOVING.
//
// STATE MACHINE (input.ts holds the approved pointer, tap, key and wheel machines)
//
// Load
//   UNSET    created, or removed: nothing set up (no listeners, observer, canvas,
//            frames, timers or layout).
//   LOADING  the layout is being built (the physics wasm is fetched). Presentation:
//            an empty canvas and no Return button.
//   READY    the layout runs. Presentation: the graph, and the Return button while
//            there is a central word.
//   FAILED   the graph cannot run. Presentation: the app's error banner (mf-app
//            shows graph-load-failed), whose text names the recovery: reload.
//   UNSET + first render, connected -> LOADING. Set up, and the layout is fetched.
//   UNSET + first render, removed before it -> UNSET. Nothing set up, nothing to undo.
//   UNSET + added back after removal -> LOADING. Set up afresh, a new layout; the
//                                    first picture cuts to the central word again.
//   UNSET + no 2D context at setup  -> FAILED. Logged, anything half set up undone,
//                                    and mf-graph-error goes to the caller.
//   LOADING + layout built        -> READY. Feed the current graph; the first
//                                    picture cuts to the central word.
//   LOADING + layout refused      -> FAILED. Logged, and mf-graph-error goes to the
//                                    caller. Nothing to retry in place: the bytes
//                                    are the build's, so only a reload can help.
//   LOADING + graphData changes   -> LOADING. Kept; fed on READY.
//   LOADING + focusNode(id)       -> LOADING. True if the graph holds id; the flight
//                                    runs on READY. False otherwise, as today.
//   READY + graphData changes     -> READY. Fed; a new central word is flown to.
//   FAILED + any property         -> FAILED. Stored, nothing drawn, no frame asked for.
//   FAILED + focusNode(id)        -> FAILED. False: there is nothing to fly.
//   any + removal                 -> UNSET. Everything set up is undone. A layout
//                                    that arrives later is dropped; a load that
//                                    fails later is logged, and reaches no caller.
//
// Frame loop
//   RESTING  no frame asked for.
//   RUNNING  one frame asked for (never two).
//   RESTING + any change          -> RUNNING.
//   RESTING + pointer move        -> one frame that picks against the last one and
//                                    draws only if the hovered word or line changed.
//   RESTING + flicker spell ends  -> RUNNING for one frame (a timer, armed at rest
//                                    while a link is unjudged, cleared on removal).
//   RUNNING + any change          -> RUNNING, no second request.
//   RUNNING + frame, still moving -> RUNNING.
//   RUNNING + frame, all still    -> RESTING. At the rung with no glow, that last
//                                    frame is drawn with sprite glow.
//   RUNNING + frame that throws   -> RESTING. Logged; the next change draws again.
//   RUNNING + rung change that resizes the canvas -> RUNNING: the resize clears the
//                                    canvas, so one more frame is drawn.
//   RESTING + rung change         -> cannot happen: rungs change only inside a frame.
//
// Guided moves (Fly-By-Framing). Every guided move is a damped glide
// (camera.ts, glideTo): the camera eases the point it looks at, its distance and
// its facing, so no move starts or stops with a jolt.
//   FREE     no framing: the camera is where the player left it.
//   FRAMING  a set of words is being framed. Each frame the layout moves, the
//            glide is re-aimed at where those words are now, so words that are
//            still spreading are followed in one move, not a string of them.
//            Presentation: the view swings and zooms toward the words.
//   FREE + a new central word          -> FRAMING every shown word round it, with
//                                         a swing (FLYBY_TURN). The first picture
//                                         cuts to the framing, then swings.
//   FREE + focusNode(id)               -> FRAMING every shown word round id, with a swing.
//   FRAMING the same word + focusNode  -> FRAMING, unchanged: no second swing.
//   any + frameWords(ids)              -> FRAMING those words alone (the words a
//                                         click loaded, with the word clicked),
//                                         with a swing. Fewer than two words that
//                                         are in the graph: nothing, false.
//   any + Return to word, forest framing -> FRAMING every shown word round the
//                                         central word, no swing: pressed twice it
//                                         ends in the same place.
//   FRAMING + words not placed or all hidden -> FRAMING, the camera left alone
//                                         until one has a place.
//   FRAMING + layout at rest and glide arrived -> FREE.
//   FRAMING + a drag, key, wheel or pinch -> FREE at once: the player's move wins.
//   Reduced motion: each framing cuts, once when asked and once when the layout
//   comes to rest.
//
// Turning (Drag-Coasts-To-Rest): a drag or held Shift+arrow owes its turn; each
// frame pays out a share, so the view eases after the pointer and coasts to rest
// when it stops. Reduced motion pays in full at once. A guided move forgets
// what is owed.
//
// Home star (a button that follows a word)
//   HIDDEN   no candidate (nothing clicked, or the central word clicked), or the
//            candidate is not drawn (hidden by a filter, behind the viewer).
//   OFFERED  the last word clicked wears an outlined crown beside it: a real
//            button, so it takes focus and has a name. Presentation: the crown
//            outline over or under the word, opposite its label.
//   OFFERED + press -> mf-node-home goes to the app, which builds the graph round
//            that word; the filled crown then sits on it. Undo: the app's toast
//            and Back. Pressed again before the app answers: the app's own guard.
//   any + candidate changes -> the button follows the new word, or hides.
//
// Return to word (a button)
//   press    -> the camera glides back to the central word, framing the shown words.
//   press again, mid-flight or after -> flies again from where it is to the same
//               place: the end state is the same (idempotent). Undo: none needed,
//               free flight moves away again. Reduced motion cuts instead of flying.
//
// Pressed ring: input's TAP_WAIT names a point; the word there carries the pressed
// ring until the wait ends.
//
// Drag pivot (the word input's orbit turns the graph round)
//   CENTRAL  the central word: after setup, a new central word, Return to word
//            and a forest framing, which all fly to it. frameWords makes the
//            first of its words (the word clicked) the pivot.
//   WORD     the word focusNode last flew to. Presentation for both: the word a
//            drag leaves at its screen point.
//   any + a flight to a word        -> that word. Logged when it changes.
//   any + orbit                     -> the camera turns round the pivot, read from the
//                                      layout at that move, since physics moves words.
//   WORD + orbit, word gone from the graph -> CENTRAL, and turns round it. Logged once.
//   WORD + orbit, word hidden by a filter -> WORD, but this move turns round the
//                                      central word. Logged once until the word shows.
//   WORD + orbit, word flown to before it has a place -> WORD, but this move turns
//                                      round the central word. Logged once ("not placed
//                                      yet") until the word has a place.
//   any + orbit, no word placed     -> nothing, no frame. Logged once, until an orbit
//                                      turns again.
//   Repeat: each orbit turns again; Return to word undoes any of them.

import { LitElement, html, css, nothing, type PropertyValues } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import type { GraphData, GraphLink, GraphNode, Rarity, RelationType } from '@/graph/types'
import { relationReach } from '@/graph/transform'
import { FOREST_RING, type ForestNodeInfo, type ForestOverlay, type ForestTarget } from '@/graph/forest'
import { createLayout, type Layout, type LayoutOptions } from '@/graph/layout'
import { createCamera, fitDistance, glideTo, look, move, orbit, resize, setCover, step, type Camera, type Vec3 } from '@/graph/camera'
import { createCoast } from '@/graph/coast'
import {
  buildFrame, flickerKey, isVisible, motionRate, motionRun, MOTION_QUIET_MS, SPARK_MS,
  type DrawEdge, type DrawNode, type Frame, type FrameFilters, type FrameInput, type GlowMethod, type LabelBox,
} from '@/graph/frame'
import { createLabelMemory, placeLabels } from '@/graph/labels'
import { createCanvasLayer, type CanvasLayer, type CanvasLayerOptions } from '@/graph/render/canvas2d'
import { FULL_QUALITY, MIN_SAMPLES, qualityStep, type Quality } from '@/graph/render/quality'
import { pick, pickEdge } from '@/graph/pick'
import { attachInput, speedsFor, type InputHandle } from '@/graph/input'
import { ghostFadesFor } from '@/graph/ghost-fade'
import { newcomers, pruneBlooms, staggerStarts } from '@/graph/bloom'
import { stepFlicker, STREAM_TICK_MS, type FlickerSpell } from '@/graph/flicker'
import { copyWord, emit, emitWordSelect, forestFramePadding, forestHoverGate, forestLanded, linkTarget, FOREST_FRAME_AT_MS } from '@/graph/events'
import { createFrameTimer, summarise, type FrameTimer } from '@/lib/frame-timer'
import { FRAME_BUDGET_MS } from '@/perf/verdict'
import { loadWasmBytes } from '@/perf/wasm-source'
import { timingOn } from '@/lib/timing'
import { getString } from '@/lib/strings'
import { StringsController } from '@/lib/strings-controller'
import type { Reach } from '@/lib/settings'
import type { MfReachPicker } from './mf-reach-picker'
import './mf-reach-picker'

/** What the element needs from the layout (graph/layout.ts). Tests pass a fake. */
export type GraphLayout = Pick<Layout, 'setGraph' | 'tick' | 'positions' | 'indexOf' | 'releaseHeld' | 'size'> & { holdOnArrival: boolean }

/** Everything the element takes from outside, so tests need no Rust, canvas or real frames. */
export interface CanvasGraphDeps {
  createLayout(options: LayoutOptions): Promise<GraphLayout>
  context?: CanvasLayerOptions['context']
  makeCanvas?: CanvasLayerOptions['makeCanvas']
  /** Fires `loadingdone` when web fonts arrive. Undefined uses document.fonts. */
  fonts?: EventTarget | null
  requestFrame(cb: FrameRequestCallback): number
  cancelFrame(id: number): void
  now(): number
  pixelRatio(): number
  /** The timing flag (lib/timing.ts): with it off the frame timer does nothing. */
  timing: boolean
  /** The flicker's dice (graph/flicker.ts). Tests pass a script. */
  random(): number
}

/** The physics module Vite bundles beside this chunk; `npm run build:wasm` makes it. */
async function wasmLayout(options: LayoutOptions): Promise<GraphLayout> {
  const url = new URL('../perf/wasm/physics.wasm', import.meta.url).href
  return createLayout(await loadWasmBytes(undefined, fetch, url), options)
}

const defaultDeps = (): CanvasGraphDeps => ({
  createLayout: wasmLayout,
  requestFrame: cb => requestAnimationFrame(cb),
  cancelFrame: id => cancelAnimationFrame(id),
  now: () => performance.now(),
  pixelRatio: () => window.devicePixelRatio || 1,
  timing: timingOn,
  random: Math.random,
})

/** A line whose dots or sparks move, so the picture changes every frame. Settled dots have no speed. */
const sparkles = (e: DrawEdge) => (e.particles > 0 && e.particleSpeed > 0) || (e.sparks !== undefined && e.sparks.length > 0)

const TAG = 'mf-force-graph'
/** How far a fly-by swings the view round the words it frames, radians (about 30 degrees). */
export const FLYBY_TURN = 0.52
/** World units kept clear round a framed group of words, so their labels fit too. */
const GROUP_MARGIN = 14
/** A framing in force starts a fresh glide only when its goal has moved this share of the distance. */
const REAIM_SHARE = 0.03
/** The home button's size, and the space between it and its word, CSS pixels. */
const HOME_BUTTON = { size: 44, gap: 2 } as const
/** The reach picker beside it: three 44 px rings, and the space either side of it, CSS pixels. */
const REACH_PICKER = { width: 3 * 44, height: 44, gap: 2 } as const

/** Where the home button goes for a drawn word, and whether that is over the word. */
export type HomeSpot = { x: number; y: number; above: boolean; node: DrawNode }

/** Over the word, or under it when its label sits over it. Null when the word is not drawn. */
function homeSpot(n: DrawNode | undefined, view: { width: number; height: number }): HomeSpot | null {
  if (!n || n.opacity <= 0 || n.x < 0 || n.x > view.width || n.y < 0 || n.y > view.height) return null
  const box = n.labelBox
  const labelOver = !!box && box.y + box.h <= n.y
  const off = n.radius + HOME_BUTTON.gap
  const x = Math.round(Math.min(view.width - HOME_BUTTON.size, Math.max(0, n.x - HOME_BUTTON.size / 2)))
  const y = Math.round(labelOver ? n.y + off : n.y - off - HOME_BUTTON.size)
  return { x, y, above: !labelOver, node: n }
}

const overlaps = (x: number, y: number, w: number, h: number, b: LabelBox): boolean =>
  x < b.x + b.w && b.x < x + w && y < b.y + b.h && b.y < y + h

/**
 * The reach picker's place in the home button's row: on the side away from the
 * word's label (after the button, when the label is over or under the word), or
 * the other side when that one has no room. Moved further from the word if it
 * would still cover the label.
 */
export function besideHome(spot: HomeSpot, width: number): { x: number; y: number } {
  const { node: n, above } = spot
  const label = n.labelBox
  const after = spot.x + HOME_BUTTON.size + REACH_PICKER.gap
  const before = spot.x - REACH_PICKER.gap - REACH_PICKER.width
  const labelAfter = !!label && label.x + label.w / 2 > n.x + 1
  const fitsAfter = after + REACH_PICKER.width <= width
  const x = labelAfter ? (before >= 0 || !fitsAfter ? before : after) : (fitsAfter || before < 0 ? after : before)
  let y = spot.y
  if (label && overlaps(x, y, REACH_PICKER.width, REACH_PICKER.height, label)) {
    y = above ? label.y - REACH_PICKER.gap - REACH_PICKER.height : label.y + label.h + REACH_PICKER.gap
  }
  return { x: Math.round(x), y: Math.round(y) }
}

/** What a guided move keeps in view: every shown word round one word, or a named group. */
type Framing = { kind: 'word'; id: string } | { kind: 'words'; ids: readonly string[] }
const sameFraming = (a: Framing | null, b: Framing): boolean =>
  !!a && a.kind === b.kind && (a.kind === 'word' ? a.id === (b as typeof a).id : a.ids.join('\n') === (b as typeof a).ids.join('\n'))
/** CSS pixels a fingertip may miss a word by. */
const TOUCH_SLOP = 22
/** CSS pixels a pointer may miss a line by. */
const LINE_REACH = { mouse: 3, touch: 11 } as const
/** Frames per timing report, about five seconds at 60 a second. */
const REPORT_FRAMES = 300
/** The camera's size until the stage has one (a test page or a hidden tab). */
const FALLBACK_SIZE = { width: 800, height: 600 }

type Phase = 'loading' | 'ready' | 'failed'

@customElement('mf-force-graph')
export class MfForceGraph extends LitElement {
  // Renders before the strings file loads; re-render when it does.
  protected readonly strings = new StringsController(this)

  static styles = css`
    :host {
      display: block;
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
    }
    .stage {
      position: absolute;
      inset: 0;
      overflow: hidden;
      background: var(--colour-bg-primary);
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
      outline: none;
    }
    .stage:focus-visible {
      outline: 2px solid var(--colour-accent-gold);
      outline-offset: -3px;
    }
    .hidden-text {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .return {
      position: absolute;
      inset-inline: 0;
      inset-block-end: calc(var(--forest-sheet-height, 0px) + env(safe-area-inset-bottom, 0px) + var(--space-md, 1rem));
      margin-inline: auto;
      inline-size: max-content;
      max-inline-size: calc(100% - 2 * var(--space-md, 1rem));
      min-block-size: 2.75rem;
      min-inline-size: 2.75rem;
      padding-block: 0.4rem;
      padding-inline: 1rem;
      border: 1px solid var(--colour-accent-gold-dim);
      border-radius: 999px;
      background: var(--colour-panel-deep);
      color: var(--colour-accent-gold);
      font-family: var(--font-heading, serif);
      font-size: 0.85rem;
      letter-spacing: 0.03em;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      cursor: pointer;
    }
    .return:hover {
      border-color: var(--colour-accent-gold);
    }
    .return:focus-visible {
      outline: 2px solid var(--colour-accent-gold);
      outline-offset: 2px;
    }
    .make-home {
      position: absolute;
      inset-block-start: 0;
      inset-inline-start: 0;
      inline-size: 44px;
      block-size: 44px;
      padding: 0;
      border: 0;
      background: none;
      display: grid;
      place-items: center;
      cursor: pointer;
      visibility: hidden;
      /* Moved by the frame loop; the page's direction does not flip it. */
      direction: ltr;
    }
    .make-home.shown {
      visibility: visible;
    }
    /* Moved by the frame loop in canvas pixels, which run left to right, so it is
       anchored at the left; inside, the rings follow the page's direction. */
    .reach-beside {
      position: absolute;
      inset-block-start: 0;
      left: 0;
      visibility: hidden;
    }
    .reach-beside.shown {
      visibility: visible;
    }
    .make-home span {
      display: grid;
      place-items: center;
      inline-size: 30px;
      block-size: 30px;
      border: 1px solid var(--colour-accent-gold-dim);
      border-radius: 50%;
      background: var(--colour-panel-deep);
      color: var(--colour-accent-gold);
    }
    .make-home svg {
      display: block;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.6;
      stroke-linejoin: round;
    }
    .make-home:hover span,
    .make-home:focus-visible span {
      border-color: var(--colour-accent-gold);
      background: var(--colour-accent-gold);
      color: var(--colour-bg-primary);
    }
    .make-home:focus-visible {
      outline: 2px solid var(--colour-accent-gold);
      outline-offset: -4px;
      border-radius: 50%;
    }
    @media (prefers-reduced-motion: no-preference) {
      .return {
        transition: border-color 160ms ease;
      }
      .make-home span {
        transition: background-color 160ms ease, color 160ms ease, border-color 160ms ease;
      }
    }
  `

  // --- The contract ---

  @property({ type: Object }) graphData: GraphData = { nodes: [], links: [] }
  @property({ type: Object }) hiddenRarities: Set<Rarity> = new Set()
  @property({ type: Object }) hiddenRelations: ReadonlySet<RelationType> = new Set()
  @property({ type: Number }) viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1024
  @property({ attribute: false }) forest: ForestOverlay | null = null
  @property({ attribute: false }) forestVisible = true
  @property({ attribute: false }) forestLit: ReadonlySet<string> | null = null
  @property({ attribute: false }) forestSelectedId: string | null = null
  /** When it turns false, words held for an arrival go free at once. */
  @property({ attribute: false }) loading = false
  /** Hold words already on screen still while newcomers settle ('mf-hold-graph'). */
  @property({ attribute: false }) holdOnArrival = false
  /** Words whose own words are being fetched: each shows the loading ring. */
  @property({ attribute: false }) loadingIds: ReadonlySet<string> | null = null
  /** CSS pixels of the graph's top and bottom that other panels cover (a phone's search bar and sheet): framing keeps clear of them. */
  @property({ attribute: false }) cover: { top: number; bottom: number } | null = null
  /** The word offered as the next home (the last one clicked): it wears the home button. */
  @property({ attribute: false }) homeCandidateId: string | null = null
  /** The reach shown by the picker beside the home button. Null shows no picker: the
   *  app passes null while the graph is locked for loading, so it is not there to focus. */
  @property({ attribute: false }) pickerReach: Reach | null = null

  /** Set before the element connects; read once, when it first renders. */
  deps: Partial<CanvasGraphDeps> = {}

  @state() private phase: Phase = 'loading'

  private d: CanvasGraphDeps = defaultDeps()
  private stage: HTMLDivElement | null = null
  private layer: CanvasLayer | null = null
  private layout: GraphLayout | null = null
  private input: InputHandle | null = null
  private resizeObserver: ResizeObserver | null = null
  private camera: Camera = createCamera(FALLBACK_SIZE)
  /** Set up, and not torn down since. Nothing starts or draws otherwise. */
  private live = false
  /** Bumped by every setup and teardown, so work begun before either is dropped. */
  private generation = 0
  private reducedMotion = false
  private resolveReady: () => void = () => {}
  /** Test hook: settles once the layout is built or has failed. Renewed at each setup. */
  __test_ready: Promise<void> = new Promise(resolve => { this.resolveReady = resolve })

  private reach: Set<string> | null = null
  private centralId: string | null = null
  /** The word a drag turns the graph round: the word last flown to. Null until the first flight. */
  private pivotId: string | null = null
  /** Why the central word stands in for the pivot, once logged; cleared when the pivot turns again or changes. */
  private pivotStandIn: 'hidden' | 'unplaced' | null = null
  /** A drag found no word to turn round and said so; quiet until one turns. */
  private orbitStalled = false
  private pendingFocus: string | null = null
  private pendingGroup: readonly string[] | null = null
  /** The guided move in force (see Guided moves in the header); null when the camera is free. */
  private framing: Framing | null = null
  /** Where the framing last aimed the camera, to tell when its words have moved on. */
  private readonly aimed = { x: 0, y: 0, z: 0, distance: 0 }
  // Turns a drag or a held key still owes (see Turning in the header).
  private readonly orbitOwed = createCoast()
  private readonly lookOwed = createCoast()
  private readonly paid = { a: 0, b: 0 }
  private labelMemory = createLabelMemory()
  // Words-Bloom-In (bloom.ts): the ids on the graph at the last feed, the words
  // new to it waiting for their first frame, and when each word still blooming
  // started. A finished bloom is dropped, so the map holds only words growing now.
  private bloomSeen = new Set<string>()
  private bloomWave: string[] = []
  private readonly blooms = new Map<string, number>()
  /** The player has moved the camera since the last guided move. */
  private playerMoved = false
  private homeButton: HTMLButtonElement | null = null
  private homeShownAt = ''
  private reachPicker: MfReachPicker | null = null
  private pickerShownAt = ''
  // Focus in the reach picker, last heard: a lock takes the picker away without
  // the player moving focus, so focus is owed to it when it comes back.
  private pickerHeldFocus = false
  private pickerOwedFocus = false
  /** Distance of the last framing flight: how deep the player works, for drag speeds. */
  private focusDepth = 150
  /** The first framing distance: where ghosts are faintest (ghost-fade.ts). */
  private ghostRef: number | null = null
  // Two maps used in turn, so a moving camera allocates none (ghostFadesFor).
  private ghostFades = new Map<string, number>()
  private ghostSpare = new Map<string, number>()
  /** Refilled each frame, so a moving graph allocates no input. */
  private frameInput: FrameInput | null = null
  private fadeCamera: Camera | null = null

  private frame: Frame | null = null
  private frameId: number | null = null
  private lastFrameAt: number | null = null
  private layoutRunning = false
  private keysHeld = false

  private spells: ReadonlyMap<string, FlickerSpell> = new Map()
  private flickerAlpha: ReadonlyMap<string, number> = new Map()
  /** When each spark still running was thrown, by flickerKey; only unjudged links keep theirs. */
  private sparks = new Map<string, number[]>()
  private streamAt = -Infinity
  /** Wakes a resting loop when the next flicker spell ends. */
  private streamTimer: ReturnType<typeof setTimeout> | null = null
  // Forest motion (see the header): when a change last woke it, how far the
  // dots have run in ms at full speed, and whether the settle has been logged.
  private motionWokeAt = -Infinity
  private motionTime = 0
  private motionSettled = true
  /** Each thing that wakes forest motion, as the last frame saw it. */
  private readonly motionSeen: Record<'graph' | 'forest' | 'lit' | 'selected' | 'hoverId' | 'hoverKey' | 'camera', unknown> = {
    graph: null, forest: null, lit: null, selected: null, hoverId: null, hoverKey: null, camera: null,
  }
  /** Something asked for a draw, not only for a hover pick. */
  private drawWanted = false
  private forestFrameTimers: ReturnType<typeof setTimeout>[] = []

  private pointerType = 'mouse'
  private hoverPoint: { x: number; y: number } | null = null
  private hoverDirty = false
  private hoverId: string | null = null
  private hoverKey = ''
  private hoverKind: ForestTarget['kind'] | null = null
  private pressedId: string | null = null
  private readonly forestHover = forestHoverGate(this)

  private quality: Quality = FULL_QUALITY
  private qualityWindow: FrameTimer = createFrameTimer(MIN_SAMPLES)
  private qualityCount = 0
  private report: { physics: FrameTimer; draw: FrameTimer; count: number } | null = null

  /** Test hook: the last frame drawn. */
  get __test_frame(): Frame | null {
    return this.frame
  }

  /** Test hook: a guided move is still gliding. */
  get __test_gliding(): boolean {
    return this.camera.glide !== null
  }

  /** Test hook: the layout the element holds, if any. */
  get __test_layout(): GraphLayout | null {
    return this.layout
  }

  /** The forest in force: none while it is hidden. */
  private get activeForest(): ForestOverlay | null {
    return this.forestVisible ? this.forest : null
  }

  private forestInfo(node: GraphNode): ForestNodeInfo | undefined {
    return this.activeForest?.byNodeId.get(node.id)
  }

  private get filters(): FrameFilters {
    return { hiddenRarities: this.hiddenRarities, hiddenRelations: this.hiddenRelations, reach: this.reach }
  }

  private central(): GraphNode | undefined {
    return this.graphData.nodes.find(n => n.relationType === 'central')
  }

  private nodeById(id: string): GraphNode | undefined {
    return this.graphData.nodes.find(n => n.id === id)
  }

  // --- Lifecycle ---

  connectedCallback(): void {
    super.connectedCallback()
    // Added back after a removal: the first render's setup has been torn down.
    if (this.hasUpdated) this.setUp()
  }

  protected firstUpdated(): void {
    // Removed before its first render: set up nothing, since nothing would tear it down.
    if (this.isConnected) this.setUp()
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.tearDown()
  }

  /** Everything tearDown undoes. A start the browser cannot support fails the graph. */
  private setUp(): void {
    if (this.live) return
    this.live = true
    const generation = ++this.generation
    this.__test_ready = new Promise(resolve => { this.resolveReady = resolve })
    this.phase = 'loading'
    // The first picture after any setup cuts to the central word.
    this.centralId = null
    this.pivotId = null
    this.pivotStandIn = null
    this.framing = null
    this.orbitOwed.clear()
    this.lookOwed.clear()
    this.labelMemory = createLabelMemory()
    // A fresh layout places every word anew, so every word blooms again.
    this.bloomSeen = new Set()
    this.bloomWave = []
    this.blooms.clear()
    this.d = { ...defaultDeps(), ...this.deps }
    this.report = this.d.timing ? { physics: createFrameTimer(REPORT_FRAMES), draw: createFrameTimer(REPORT_FRAMES), count: 0 } : null
    try {
      this.attach()
    } catch (err) {
      console.error(`[${TAG}] the graph could not start: this browser cannot draw it`, err)
      this.tearDown()
      this.fail(err)
      return
    }
    void this.load(generation)
  }

  private attach(): void {
    const stage = this.renderRoot.querySelector<HTMLDivElement>('.stage')!
    this.stage = stage
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const { width, height } = this.measure()
    this.camera = createCamera({ width, height, reducedMotion: this.reducedMotion, coverTop: this.cover?.top, coverBottom: this.cover?.bottom })
    this.layer = createCanvasLayer({
      context: this.d.context,
      makeCanvas: this.d.makeCanvas,
      fonts: this.d.fonts,
      onMeasureChange: () => this.requestDraw(),
    })
    this.layer.mount(stage)
    this.layer.resize(width, height, this.pixelRatio())
    stage.addEventListener('pointerdown', this.notePointer, { capture: true })
    stage.addEventListener('pointermove', this.notePointer, { capture: true })
    this.input = attachInput(stage, {
      look: (dYaw, dPitch) => this.turnBy('look', dYaw, dPitch),
      orbit: (dYaw, dPitch) => this.turnBy('orbit', dYaw, dPitch),
      move: (forward, right, up) => {
        this.framing = null
        this.playerMoved = true
        this.setCamera(move(this.camera, forward, right, up))
      },
      hover: (x, y) => this.hoverAt({ x, y }),
      hoverEnd: () => this.hoverAt(null),
      select: (x, y) => this.onSelect(x, y),
      activate: (x, y) => this.onActivate(x, y),
      copy: (x, y) => this.onCopy(x, y),
      context: (x, y) => this.onContext(x, y),
      isTarget: (x, y) => this.wordAt(x, y) !== null,
      keysHeld: held => {
        this.keysHeld = held
        if (held) this.requestDraw()
      },
      tapWait: at => this.setPressed(at ? this.wordAt(at.x, at.y)?.id ?? null : null),
    }, speedsFor(height, this.camera.fov, this.focusDepth))
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.onResize())
      this.resizeObserver.observe(stage)
    }
  }

  private tearDown(): void {
    this.live = false
    this.generation++
    if (this.frameId !== null) this.d.cancelFrame(this.frameId)
    this.frameId = null
    this.lastFrameAt = null
    this.forestFrameTimers.forEach(clearTimeout)
    this.forestFrameTimers = []
    this.clearStreamTimer()
    this.drawWanted = false
    this.input?.()
    this.input = null
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.stage?.removeEventListener('pointerdown', this.notePointer, { capture: true })
    this.stage?.removeEventListener('pointermove', this.notePointer, { capture: true })
    this.layer?.destroy()
    this.layer = null
    // Dropped, not kept for a return: the next setup builds a fresh one.
    this.layout = null
    this.frameInput = null
    this.frame = null
    this.keysHeld = false
    this.pressedId = null
    this.hoverPoint = null
    this.framing = null
    this.orbitOwed.clear()
    this.lookOwed.clear()
    this.homeButton = null
    this.homeShownAt = ''
    this.reachPicker = null
    this.pickerShownAt = ''
  }

  /** The graph cannot run. The caller shows why; only a reload can help. */
  private fail(err: unknown): void {
    this.phase = 'failed'
    this.dispatchEvent(new CustomEvent('mf-graph-error', { detail: { error: err }, bubbles: true, composed: true }))
    this.resolveReady()
  }

  private async load(generation: number): Promise<void> {
    const ready = this.resolveReady
    const options: LayoutOptions = {
      depthOf: node => this.forestInfo(node)?.depth,
      ring: FOREST_RING,
      holdOnArrival: this.holdOnArrival,
    }
    try {
      const layout = await this.d.createLayout(options)
      if (generation !== this.generation) {
        console.debug(`[${TAG}] a layout arrived after the graph was removed; dropped`)
        return
      }
      layout.holdOnArrival = this.holdOnArrival
      this.layout = layout
      this.phase = 'ready'
      console.debug(`[${TAG}] layout ready`)
      this.feed()
      if (this.pendingFocus !== null) {
        this.frameOn({ kind: 'word', id: this.pendingFocus }, { turn: FLYBY_TURN })
        this.pendingFocus = null
      }
      if (this.pendingGroup !== null) {
        this.frameWords(this.pendingGroup)
        this.pendingGroup = null
      }
    } catch (err) {
      // Logged even after removal, so a failed load is never silent.
      console.error(`[${TAG}] the graph could not start: its physics module did not load`, err)
      if (generation === this.generation) this.fail(err)
    } finally {
      ready()
    }
  }

  willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('graphData') || changed.has('hiddenRelations')) {
      this.reach = relationReach(this.graphData, this.hiddenRelations)
    }
  }

  updated(changed: PropertyValues<this>): void {
    if (!this.live) return
    if (changed.has('holdOnArrival') && this.layout) this.layout.holdOnArrival = this.holdOnArrival
    if (changed.has('cover')) this.onCover()
    if (changed.has('graphData') || changed.has('forest') || changed.has('forestVisible')) this.streamAt = -Infinity
    if (changed.has('graphData')) this.feed()
    if (changed.has('forest') && forestLanded(changed.get('forest') as ForestOverlay | null | undefined, this.forest)) {
      this.scheduleForestFraming()
    }
    // After the feed above, so the last arrival's warm-up still ran held.
    if (changed.has('loading') && !this.loading) this.layout?.releaseHeld('loading finished')
    this.findHomeControls()
    this.hoverDirty = true
    this.requestDraw()
  }

  // --- Layout and camera ---

  private feed(): void {
    const layout = this.layout
    if (!layout) return
    const { nodes, links } = this.graphData
    try {
      layout.setGraph(nodes, links)
    } catch (err) {
      // Bad data from the caller: the last good graph stays on screen.
      console.error(`[${TAG}] the layout refused the graph; the last one stays`, err)
      return
    }
    this.noteArrivals(nodes)
    this.layoutRunning = true
    const central = this.central()
    if (central && central.id !== this.centralId) {
      const first = this.centralId === null
      this.centralId = central.id
      console.debug(`[${TAG}] central word`, { id: central.id, first })
      // The first picture cuts to the framing, so nothing flies in from nowhere, then swings.
      if (first) this.frameOn({ kind: 'word', id: central.id }, { cut: true })
      this.frameOn({ kind: 'word', id: central.id }, { turn: FLYBY_TURN, again: true })
    }
    this.requestDraw()
  }

  /**
   * Queue the words new to the graph to bloom. They start on the next frame
   * drawn, not now, so a slow first frame cannot skip part of the growth.
   */
  private noteArrivals(nodes: readonly GraphNode[]): void {
    const wave = newcomers(nodes, this.bloomSeen)
    this.bloomSeen = new Set(nodes.map(n => n.id))
    if (wave.length === 0) return
    console.debug(`[${TAG}] new words bloom in`, { count: wave.length })
    this.bloomWave = this.bloomWave.concat(wave)
  }

  private positionOf = (node: { id: string }, out: Vec3): boolean => {
    const layout = this.layout
    const i = layout ? layout.indexOf(node.id) : -1
    if (!layout || i < 0) return false
    const p = layout.positions()
    out.x = p[3 * i]
    out.y = p[3 * i + 1]
    out.z = p[3 * i + 2]
    return Number.isFinite(out.x) && Number.isFinite(out.y) && Number.isFinite(out.z)
  }

  /** How far the shown words reach from `centre`, ghosts aside. O(words). */
  private reachFrom(centre: Vec3): number {
    const forest = this.activeForest
    const filters = this.filters
    const at: Vec3 = { x: 0, y: 0, z: 0 }
    let r = 0
    for (const n of this.graphData.nodes) {
      if (n.ghost || !isVisible(n, forest?.byNodeId.get(n.id), forest !== null, filters) || !this.positionOf(n, at)) continue
      r = Math.max(r, Math.hypot(at.x - centre.x, at.y - centre.y, at.z - centre.z))
    }
    return r
  }

  private flyHome(): void {
    if (this.centralId !== null) this.frameOn({ kind: 'word', id: this.centralId }, { again: true })
  }

  /**
   * Where a framing aims the camera now: the point to look at and how far back
   * to stand. False when none of its words has a place yet. O(words).
   */
  private aimOf(framing: Framing, out: { x: number; y: number; z: number; distance: number }): boolean {
    const padding = forestFramePadding(this.viewportWidth)
    const at: Vec3 = { x: 0, y: 0, z: 0 }
    if (framing.kind === 'word') {
      // A word not placed yet is aimed at the origin, where a fresh layout centres.
      if (!this.positionOf({ id: framing.id }, at)) at.x = at.y = at.z = 0
      out.x = at.x
      out.y = at.y
      out.z = at.z
      out.distance = fitDistance(this.camera, this.reachFrom(at), padding)
      return true
    }
    // A named group: the middle of the words that are shown and placed, and far enough back for all of them.
    const forest = this.activeForest
    const filters = this.filters
    const shown: Vec3[] = []
    for (const id of framing.ids) {
      const node = this.nodeById(id)
      if (!node || !isVisible(node, forest?.byNodeId.get(id), forest !== null, filters) || !this.positionOf(node, at)) continue
      shown.push({ ...at })
    }
    if (shown.length === 0) return false
    let x = 0, y = 0, z = 0
    for (const p of shown) {
      x += p.x / shown.length
      y += p.y / shown.length
      z += p.z / shown.length
    }
    let r = 0
    for (const p of shown) r = Math.max(r, Math.hypot(p.x - x, p.y - y, p.z - z))
    out.x = x
    out.y = y
    out.z = z
    out.distance = fitDistance(this.camera, r + GROUP_MARGIN, padding)
    return true
  }

  /**
   * Start a guided move that frames `framing` (see Guided moves in the header).
   * `turn` swings the view round the words as it goes. `cut` goes there at
   * once. A framing already in force is left to run, with no second swing,
   * unless `again` asks for the move afresh.
   */
  private frameOn(framing: Framing, { turn, cut = false, again = false }: { turn?: number; cut?: boolean; again?: boolean } = {}): void {
    if (!this.layout) return
    if (!again && !cut && sameFraming(this.framing, framing)) return
    this.framing = framing
    this.playerMoved = false
    this.setPivot(framing.kind === 'word' ? framing.id : framing.ids[0])
    this.orbitOwed.clear()
    this.lookOwed.clear()
    this.aim(cut, turn)
  }

  /** Aim the camera at the framing in force: start, re-aim or cut its glide. */
  private aim(cut: boolean, turn?: number): void {
    const framing = this.framing
    const aimed = this.aimed
    if (!framing || !this.aimOf(framing, aimed)) {
      this.requestDraw()
      return
    }
    this.focusDepth = aimed.distance
    if (this.ghostRef === null) this.ghostRef = aimed.distance
    this.input?.setOptions(speedsFor(this.camera.height, this.camera.fov, aimed.distance))
    const now = this.d.now()
    if (cut) {
      const still = glideTo({ ...this.camera, glide: null, reducedMotion: true }, aimed, aimed.distance, now, { turn: turn ?? 0 })
      this.setCamera({ ...still, reducedMotion: this.camera.reducedMotion })
    } else {
      this.setCamera(glideTo(this.camera, aimed, aimed.distance, now, { turn }))
    }
  }

  /** Whether the framing's words have moved far enough from where the camera was last aimed to be worth a new glide. */
  private aimDrifted(framing: Framing): boolean {
    const was = { ...this.aimed }
    const probe = { x: 0, y: 0, z: 0, distance: 0 }
    if (!this.aimOf(framing, probe)) return false
    const slack = REAIM_SHARE * was.distance
    return !(was.distance > 0) || Math.hypot(probe.x - was.x, probe.y - was.y, probe.z - was.z) > slack || Math.abs(probe.distance - was.distance) > slack
  }

  /**
   * Keep a framing on its words while the layout moves them, and end it once
   * all is still. A glide in flight is re-aimed and keeps its speed; one that
   * has arrived starts again only when the words have drifted. Reduced motion
   * cuts once, when the layout comes to rest.
   */
  private trackFraming(layoutStepped: boolean): void {
    const framing = this.framing
    if (!framing) return
    if (layoutStepped) {
      if (this.reducedMotion) {
        if (!this.layoutRunning) this.aim(true, 0)
      } else if (this.camera.glide || this.aimDrifted(framing)) {
        this.aim(false)
      }
    }
    if (!this.layoutRunning && !this.camera.glide) {
      this.framing = null
      console.debug(`[${TAG}] framing done`, framing.kind === 'word' ? { id: framing.id } : { words: framing.ids.length })
    }
  }

  /**
   * Fly the camera to a node, framing every shown word round it. Returns false
   * when the graph does not hold it. While the layout is still loading the
   * flight waits for it.
   */
  focusNode(id: string): boolean {
    if (!this.nodeById(id)) {
      console.debug(`[${TAG}] focusNode: no such node`, { id })
      return false
    }
    if (this.phase === 'failed') {
      console.debug(`[${TAG}] focusNode: the graph failed to start`, { id })
      return false
    }
    if (!this.layout) {
      this.pendingFocus = id
      return true
    }
    this.frameOn({ kind: 'word', id }, { turn: FLYBY_TURN })
    return true
  }

  /**
   * Fly the camera to frame a group of words: the words a click loaded, with
   * the word clicked first, which becomes the word a drag turns round. Ids the
   * graph does not hold are dropped. Returns false, and moves nothing, when
   * fewer than two are left (a click that loaded no new word has nowhere new to
   * show) or the graph failed. While the layout is still loading the flight
   * waits for it.
   */
  frameWords(ids: readonly string[]): boolean {
    const known = [...new Set(ids)].filter(id => this.nodeById(id))
    if (known.length < 2 || this.phase === 'failed') {
      console.debug(`[${TAG}] frameWords: nothing to frame`, { asked: ids.length, known: known.length, phase: this.phase })
      return false
    }
    if (!this.layout) {
      this.pendingGroup = known
      return true
    }
    console.debug(`[${TAG}] framing new words`, { round: known[0], words: known.length - 1 })
    this.frameOn({ kind: 'words', ids: known }, { turn: FLYBY_TURN, again: true })
    return true
  }

  private onReturn = (): void => {
    console.debug(`[${TAG}] return to word`, { id: this.centralId })
    this.flyHome()
  }

  private onMakeHome = (): void => {
    const node = this.homeCandidateId ? this.nodeById(this.homeCandidateId) : undefined
    if (!node) return
    console.debug(`[${TAG}] home star asked for`, { id: node.id })
    emit(this, 'mf-node-home', node)
  }

  private scheduleForestFraming(): void {
    this.forestFrameTimers.forEach(clearTimeout)
    this.forestFrameTimers = FOREST_FRAME_AT_MS.map(ms => setTimeout(() => this.flyHome(), ms))
  }

  private setPivot(id: string): void {
    if (id === this.pivotId) return
    this.pivotId = id
    this.pivotStandIn = null
    console.debug(`[${TAG}] orbit pivot`, { id })
  }

  /** Why the word `id` cannot be turned round now, or null with its place in `out`. */
  private pivotBlocked(id: string, out: Vec3): 'gone' | 'hidden' | 'unplaced' | null {
    const node = this.nodeById(id)
    if (!node) return 'gone'
    if (!isVisible(node, this.forestInfo(node), this.activeForest !== null, this.filters)) return 'hidden'
    return this.positionOf(node, out) ? null : 'unplaced'
  }

  /**
   * Where the pivot word is now. A pivot that has left the graph gives way to the
   * central word for good; one hidden by a filter, or flown to before it has a
   * place, gives way for this move only and stays the pivot.
   */
  private pivotAt(out: Vec3): boolean {
    const id = this.pivotId ?? this.centralId
    if (id === null) return false
    const blocked = this.pivotBlocked(id, out)
    if (blocked === null) {
      this.pivotStandIn = null
      return true
    }
    const central = this.centralId
    if (central === null || id === central || !this.positionOf({ id: central }, out)) return false
    if (blocked === 'gone') {
      console.debug(`[${TAG}] orbit pivot left the graph; turning round the central word`, { gone: id, id: central })
      this.pivotId = central
    } else if (this.pivotStandIn !== blocked) {
      const why = blocked === 'hidden' ? 'is hidden by a filter' : 'is not placed yet'
      console.debug(`[${TAG}] orbit pivot ${why}; turning round the central word until it shows`, { pivot: id, id: central })
    }
    this.pivotStandIn = blocked === 'gone' ? null : blocked
    return true
  }

  /** A turn the player asked for: owed and paid out over frames, or applied at once under reduced motion. It ends any framing. */
  private turnBy(kind: 'look' | 'orbit', dYaw: number, dPitch: number): void {
    this.framing = null
    this.playerMoved = true
    // With nothing to turn round, or no smoothing wanted, the turn is not owed: it happens (or stalls) now.
    if (this.reducedMotion || (kind === 'orbit' && !this.layout)) {
      if (kind === 'orbit') this.orbitBy(dYaw, dPitch)
      else this.setCamera(look(this.camera, dYaw, dPitch))
      return
    }
    ;(kind === 'orbit' ? this.orbitOwed : this.lookOwed).push(dYaw, dPitch)
    this.requestDraw()
  }

  /** Pay out this frame's share of the turns owed. True while more is owed. */
  private payTurns(dt: number): boolean {
    const paid = this.paid
    let more = false
    if (this.orbitOwed.owed) {
      more = this.orbitOwed.take(dt, paid)
      this.orbitBy(paid.a, paid.b)
      // Nothing to turn round: what is owed would wait for ever.
      if (this.orbitStalled) {
        this.orbitOwed.clear()
        more = false
      }
    }
    if (this.lookOwed.owed) {
      more = this.lookOwed.take(dt, paid) || more
      this.camera = look(this.camera, paid.a, paid.b)
    }
    return more
  }

  /** Turn the graph round the pivot word, read where it is now: physics may have moved it. */
  private orbitBy(dYaw: number, dPitch: number): void {
    const at: Vec3 = { x: 0, y: 0, z: 0 }
    if (!this.pivotAt(at)) {
      if (!this.orbitStalled) console.debug(`[${TAG}] orbit: no word placed yet; the drag turns nothing`, { pivot: this.pivotId ?? this.centralId })
      this.orbitStalled = true
      return
    }
    this.orbitStalled = false
    this.setCamera(orbit(this.camera, at, dYaw, dPitch))
  }

  private setCamera(camera: Camera): void {
    this.camera = camera
    this.requestDraw()
  }

  private measure(): { width: number; height: number } {
    const w = this.stage?.clientWidth ?? 0
    const h = this.stage?.clientHeight ?? 0
    return w > 0 && h > 0 ? { width: w, height: h } : { width: this.camera.width, height: this.camera.height }
  }

  private pixelRatio(): number {
    return Math.min(this.d.pixelRatio(), this.quality.pixelRatioCap)
  }

  /** The covered top or bottom changed: the view's centre moves with it, and a still camera glides to frame the central word again. */
  private onCover(): void {
    const next = setCover(this.camera, this.cover?.top ?? 0, this.cover?.bottom ?? 0)
    if (next === this.camera) return
    console.debug(`[${TAG}] cover`, { top: next.coverTop, bottom: next.coverBottom })
    this.camera = next
    // Only where the camera sits at a framing of the central word: a view the player chose is left alone.
    if (this.layout && this.pivotId !== null && this.pivotId === this.centralId && !this.playerMoved) this.flyHome()
  }

  private onResize(): void {
    if (!this.layer) return
    const { width, height } = this.measure()
    this.camera = resize(this.camera, width, height)
    this.layer.resize(width, height, this.pixelRatio())
    this.input?.setOptions(speedsFor(height, this.camera.fov, this.focusDepth))
    this.requestDraw()
  }

  // --- Input ---

  private notePointer = (e: Event): void => {
    this.pointerType = (e as PointerEvent).pointerType || 'mouse'
  }

  private wordAt(x: number, y: number) {
    return this.frame ? pick(this.frame, x, y, this.pointerType === 'touch' ? TOUCH_SLOP : 0) : null
  }

  /** The forest link under a point, when a forest is shown. Other lines are background. */
  private forestLinkAt(x: number, y: number): ForestTarget | null {
    const frame = this.frame
    if (!frame || !this.activeForest) return null
    const links = this.graphData.links
    const reach = this.pointerType === 'touch' ? LINE_REACH.touch : LINE_REACH.mouse
    const edge = pickEdge(frame, x, y, reach, e => !!links[e.link]?.metaphor)
    return edge ? linkTarget(links[edge.link]) : null
  }

  private onSelect(x: number, y: number): void {
    const hit = this.wordAt(x, y)
    const node = hit && this.nodeById(hit.id)
    if (node) {
      emitWordSelect(this, node, this.forestInfo(node))
      return
    }
    const link = this.forestLinkAt(x, y)
    if (link) emit(this, 'mf-forest-select', { target: link })
    else if (this.activeForest) emit(this, 'mf-forest-select', { target: null })
  }

  private onActivate(x: number, y: number): void {
    const hit = this.wordAt(x, y)
    const node = hit && this.nodeById(hit.id)
    // The app looks the word up; feed() flies to it once it is the central word.
    if (node) emit(this, 'mf-node-navigate', node)
  }

  private onCopy(x: number, y: number): void {
    const hit = this.wordAt(x, y)
    const node = hit && this.nodeById(hit.id)
    if (node) copyWord(this, node.word)
  }

  private onContext(x: number, y: number): boolean {
    const hit = this.frame ? pick(this.frame, x, y, 0) : null
    const node = hit && this.nodeById(hit.id)
    if (!node) return false
    copyWord(this, node.word)
    return true
  }

  /** Hover is picked at most once a frame, at the latest point. It asks for a
   *  frame, not a draw: the frame draws only if what is under the pointer changed. */
  private hoverAt(point: { x: number; y: number } | null): void {
    this.hoverPoint = point
    this.hoverDirty = true
    this.requestFrame()
  }

  /** Picks against the last frame drawn. True when the hovered word or line changed. */
  private resolveHover(): boolean {
    this.hoverDirty = false
    const p = this.hoverPoint
    const frame = this.frame
    const hit = p && frame ? pick(frame, p.x, p.y, 0) : null
    const node = hit && this.nodeById(hit.id)
    let target: ForestTarget | null = null
    if (node) {
      const info = this.forestInfo(node)
      if (info) target = { kind: 'node', id: info.forestId }
    } else if (p) {
      target = this.forestLinkAt(p.x, p.y)
    }
    const id = node ? node.id : null
    const wordChanged = id !== this.hoverId
    this.hoverId = id
    if (this.stage) this.stage.style.cursor = node || target ? 'pointer' : ''
    const key = target ? JSON.stringify(target) : ''
    if (key === this.hoverKey) return wordChanged
    // The old renderer tracked word and line hovers apart, so going straight from
    // one kind to the other first ended the old hover. Kept, so the panel sees the same.
    if (target && this.hoverKind !== null && this.hoverKind !== target.kind) this.forestHover(null, this.pointerType)
    this.hoverKey = key
    this.hoverKind = target ? target.kind : null
    if (this.activeForest || !target) this.forestHover(target, this.pointerType)
    return true
  }

  private setPressed(id: string | null): void {
    if (id === this.pressedId) return
    this.pressedId = id
    this.requestDraw()
  }

  // --- The frame loop ---

  private requestDraw(): void {
    this.drawWanted = true
    this.requestFrame()
  }

  private requestFrame(): void {
    if (this.frameId !== null || !this.layer || !this.live) return
    this.frameId = this.d.requestFrame(this.onFrame)
  }

  private onFrame = (): void => {
    this.frameId = null
    const layer = this.layer
    if (!layer || !this.live) return
    try {
      this.drawFrame(layer)
    } catch (err) {
      // The frame is dropped; the next change asks for a fresh one.
      console.error(`[${TAG}] a frame failed; the next change draws again`, err)
      this.lastFrameAt = null
    }
  }

  private drawFrame(layer: CanvasLayer): void {
    const wanted = this.drawWanted
    this.drawWanted = false
    // Only the pointer moved over a resting graph: draw only if what it is over changed.
    if (!wanted && !(this.hoverDirty && this.resolveHover())) return
    this.clearStreamTimer()
    const now = this.d.now()
    const dt = this.lastFrameAt === null ? 16 : now - this.lastFrameAt
    this.lastFrameAt = now
    let moving = false

    let physicsMs = 0
    // The step that returns false still moves the words, so it counts as a move.
    const layoutStepped = !!this.layout && this.layoutRunning
    if (this.layout && this.layoutRunning) {
      const t0 = this.report ? this.d.now() : 0
      this.layoutRunning = this.layout.tick()
      if (this.report) physicsMs = this.d.now() - t0
      moving = this.layoutRunning
    }
    moving = this.stepCamera(dt, now, layoutStepped) || moving
    this.updateGhostFades(layoutStepped)
    if (this.hoverDirty) this.resolveHover()
    // Before the flicker step, so a spark a change allows is thrown in the same frame.
    this.stepMotion(now, dt)
    moving = this.stepTimed(now) || moving

    // The lowest rung drops the glow only while the picture moves: a still
    // picture is drawn once, so it can afford sprite glow.
    const glow = !moving && this.quality.glow === 'off' ? 'sprite' : this.quality.glow
    const frame = this.layout ? buildFrame(this.frameInputAt(this.layout, now, glow)) : { time: now, nodes: [], edges: [], glow }
    moving = this.placeFrameLabels(frame, layer, now) || moving
    const t1 = this.d.now()
    layer.draw(frame)
    const drawMs = this.d.now() - t1
    this.frame = frame
    this.placeHomeButton(frame)
    moving = this.ringTurns(frame) || moving
    // A frame drawn above its rung would mislead the quality steps.
    this.recordTimes(physicsMs, drawMs, glow === this.quality.glow)

    if (frame.edges.some(sparkles)) moving = true
    if (moving) {
      this.requestDraw()
    } else {
      this.lastFrameAt = null
      this.wakeForFlicker(now)
    }
  }

  /** Everything that moves the camera this frame: held keys, turns still owed, a framing's re-aim, and the glide itself. True while any goes on. */
  private stepCamera(dt: number, now: number, layoutStepped: boolean): boolean {
    let moving = false
    if (this.keysHeld && this.input) {
      this.keysHeld = this.input.tick(dt)
      moving = this.keysHeld
    }
    moving = this.payTurns(dt) || moving
    this.trackFraming(layoutStepped)
    const flight = step(this.camera, now)
    this.camera = flight.camera
    return flight.moving || moving
  }

  /** Place the frame's labels with the memory, so they hold their place and ease. True while one eases. */
  private placeFrameLabels(frame: Frame, layer: CanvasLayer, now: number): boolean {
    return placeLabels(frame, layer.measure, this.hoverId, {
      viewport: { width: this.camera.width, height: this.camera.height },
      memory: this.labelMemory,
      now,
      fadeMs: this.reducedMotion ? 0 : undefined,
    })
  }

  /** A loading ring turns, so the picture changes every frame while one is drawn. */
  private ringTurns(frame: Frame): boolean {
    return !this.reducedMotion && !!this.loadingIds && this.loadingIds.size > 0 && frame.nodes.some(n => n.loading)
  }

  /** What changes with the clock alone: the forest's stream and the words still blooming. True while either does. */
  private stepTimed(now: number): boolean {
    const streaming = this.stepStream(now)
    return this.stepBlooms(now) || streaming
  }

  /** Start the words waiting for their first frame, as one wave, and forget finished blooms. True while a word still blooms. */
  private stepBlooms(now: number): boolean {
    if (this.bloomWave.length > 0) {
      staggerStarts(this.bloomWave, now, this.blooms)
      this.bloomWave = []
    }
    return pruneBlooms(this.blooms, now, this.reducedMotion)
  }

  /** Steps the flicker no more often than the old renderer did. True while a
   *  dropped word or line fades, which changes every frame. Reduced motion
   *  flickers nothing. */
  private stepStream(now: number): boolean {
    if (!this.activeForest) {
      if (this.spells.size > 0) {
        this.spells = new Map()
        this.flickerAlpha = new Map()
      }
      this.sparks.clear()
      return false
    }
    const links = this.graphData.links
    if (!this.reducedMotion && now - this.streamAt >= STREAM_TICK_MS) {
      const step = stepFlicker(links, this.spells, now, this.d.random)
      this.spells = step.spells
      const alpha = new Map<string, number>()
      for (const [key, spell] of this.spells) alpha.set(key, spell.alpha)
      this.flickerAlpha = alpha
      this.streamAt = now
      this.keepSparks(step.sparks, now)
    }
    return links.some(l => l.metaphor?.stream === 'fading' && (l.metaphor.fadeUntil ?? 0) > now) || this.wordFading(now)
  }

  /** A dropped word still fading out. A word can fade with no line of its own fading, so lines alone do not say. */
  private wordFading(now: number): boolean {
    for (const info of this.activeForest?.byNodeId.values() ?? []) if (info.stream === 'fading' && (info.fadeUntil ?? 0) > now) return true
    return false
  }

  /** Add the sparks this step threw, unless forest motion is settling, and forget any that ran out or whose link is no longer unjudged. */
  private keepSparks(thrown: readonly GraphLink[], now: number): void {
    for (const [key, times] of this.sparks) {
      const running = this.spells.has(key) ? times.filter(t => now - t < SPARK_MS) : []
      if (running.length > 0) this.sparks.set(key, running)
      else this.sparks.delete(key)
    }
    // Past the quiet window no new spark is thrown; one in flight runs on.
    if (now - this.motionWokeAt >= MOTION_QUIET_MS) return
    for (const link of thrown) {
      const key = flickerKey(link)
      const times = this.sparks.get(key)
      if (times) times.push(now)
      else this.sparks.set(key, [now])
    }
  }

  /** An unjudged link's flicker changes only when a spell ends, so a resting loop
   *  is woken then, on the stream's tick, rather than run every frame. */
  private wakeForFlicker(now: number): void {
    if (!this.activeForest || this.reducedMotion) return
    let next = Infinity
    for (const spell of this.spells.values()) next = Math.min(next, spell.until)
    if (next === Infinity) return
    const at = Math.max(next, this.streamAt + STREAM_TICK_MS)
    this.streamTimer = setTimeout(() => {
      this.streamTimer = null
      this.requestDraw()
    }, Math.max(0, at - now))
  }

  /** Restart the quiet window if anything forest motion answers to has changed
   *  since the last frame, then run the dots' clock on by this frame's share. */
  private stepMotion(now: number, dt: number): void {
    if (this.motionSourcesChanged()) {
      if (this.activeForest && motionRate(now - this.motionWokeAt) < 1) console.debug(`[${TAG}] forest motion wakes`)
      this.motionWokeAt = now
      this.motionSettled = false
    }
    const since = now - this.motionWokeAt
    this.motionTime += motionRun(since) - motionRun(since - dt)
    if (!this.motionSettled && motionRate(since) === 0) {
      this.motionSettled = true
      if (this.activeForest) console.debug(`[${TAG}] forest motion settled`, { quietMs: MOTION_QUIET_MS })
    }
  }

  /** True when a thing that wakes forest motion differs from what the last frame saw; the record is brought up to date. */
  private motionSourcesChanged(): boolean {
    const seen = this.motionSeen
    const changed = seen.graph !== this.graphData || seen.forest !== this.activeForest || seen.lit !== this.forestLit
      || seen.selected !== this.forestSelectedId || seen.hoverId !== this.hoverId || seen.hoverKey !== this.hoverKey
      || seen.camera !== this.camera
    if (!changed) return false
    seen.graph = this.graphData
    seen.forest = this.activeForest
    seen.lit = this.forestLit
    seen.selected = this.forestSelectedId
    seen.hoverId = this.hoverId
    seen.hoverKey = this.hoverKey
    seen.camera = this.camera
    return true
  }

  /** The frame's input, with the dots' clock and how fast it runs now. */
  private frameInputAt(layout: GraphLayout, now: number, glow: GlowMethod): FrameInput {
    const input = this.fillFrameInput(layout, now, glow)
    input.motionTime = this.motionTime
    input.motionRate = motionRate(now - this.motionWokeAt)
    return input
  }

  private clearStreamTimer(): void {
    if (this.streamTimer === null) return
    clearTimeout(this.streamTimer)
    this.streamTimer = null
  }

  private fillFrameInput(layout: GraphLayout, time: number, glow: GlowMethod): FrameInput {
    const input = (this.frameInput ??= {
      nodes: [], links: [], layout, time,
      camera: this.camera,
      filters: { hiddenRarities: this.hiddenRarities, hiddenRelations: this.hiddenRelations, reach: this.reach },
    })
    const filters = input.filters
    filters.hiddenRarities = this.hiddenRarities
    filters.hiddenRelations = this.hiddenRelations
    filters.reach = this.reach
    input.nodes = this.graphData.nodes
    input.links = this.graphData.links
    input.layout = layout
    input.camera = this.camera
    input.time = time
    input.glow = glow
    input.forest = this.activeForest?.byNodeId ?? null
    input.lit = this.forestLit
    input.selectedForestId = this.forestSelectedId
    input.ghostFades = this.ghostFades
    input.flicker = this.flickerAlpha
    input.sparks = this.sparks
    input.reducedMotion = this.reducedMotion
    input.pressedId = this.pressedId
    input.hoverId = this.hoverId
    input.loadingIds = this.loadingIds
    input.labelDepth = this.focusDepth
    input.blooms = this.blooms
    return input
  }

  /** Pick up the home button and the reach picker after a render made or removed them. */
  private findHomeControls(): void {
    const button = this.renderRoot.querySelector<HTMLButtonElement>('.make-home')
    if (button !== this.homeButton) {
      this.homeButton = button
      this.homeShownAt = ''
    }
    const picker = this.renderRoot.querySelector<MfReachPicker>('.reach-beside')
    if (picker !== this.reachPicker) {
      this.reachPicker = picker
      this.pickerShownAt = ''
      this.pickerOwedFocus = picker !== null && this.pickerHeldFocus
    }
  }

  /**
   * Put the home button by the candidate word as this frame drew it (homeSpot),
   * and the reach picker beside it (besideHome). Both hide when the word is not
   * drawn. Writes a style only when a place changed, so a still graph writes none.
   */
  private placeHomeButton(frame: Frame): void {
    const id = this.homeCandidateId
    const spot = id === null ? null : homeSpot(frame.nodes.find(d => d.id === id), this.camera)
    const button = this.homeButton
    const at = spot ? `translate(${spot.x}px, ${spot.y}px)` : ''
    if (button && at !== this.homeShownAt) {
      this.homeShownAt = at
      button.classList.toggle('shown', at !== '')
      if (at) button.style.transform = at
    }
    this.placeReachPicker(spot)
  }

  /** The picker's words go on the side of it away from the word. */
  private placeReachPicker(spot: HomeSpot | null): void {
    const picker = this.reachPicker
    if (!picker) return
    const place = spot ? besideHome(spot, this.camera.width) : null
    const at = place ? `translate(${place.x}px, ${place.y}px)` : ''
    const key = `${at}|${spot?.above}`
    if (key === this.pickerShownAt) return
    this.pickerShownAt = key
    picker.classList.toggle('shown', at !== '')
    if (at) picker.style.transform = at
    picker.captionAbove = spot?.above ?? false
    if (at && this.pickerOwedFocus) this.returnPickerFocus(picker)
  }

  /** Once the picker is back on screen; not if the player has put focus somewhere since. */
  private returnPickerFocus(picker: MfReachPicker): void {
    this.pickerOwedFocus = false
    const active = document.activeElement
    if (active && active !== document.body) return
    console.debug(`[${TAG}] focus back to the reach picker after the lock`)
    picker.focusChosen()
  }

  private readonly onPickerFocusIn = (): void => { this.pickerHeldFocus = true }
  // Focus that went somewhere is the player's move; focus that went nowhere was taken.
  private readonly onPickerFocusOut = (e: FocusEvent): void => { if (e.relatedTarget) this.pickerHeldFocus = false }

  /** Re-read the ghosts' fades only when the camera or the layout moved. */
  private updateGhostFades(layoutStepped: boolean): void {
    if (this.ghostRef === null || !this.layout) return
    if (this.camera === this.fadeCamera && !layoutStepped) return
    this.fadeCamera = this.camera
    const fades = ghostFadesFor(this.graphData.nodes, this.positionOf, this.camera, this.ghostRef, this.ghostFades, this.ghostSpare)
    if (fades) {
      this.ghostSpare = this.ghostFades
      this.ghostFades = fades
    }
  }

  /** Draw work feeds the quality steps; with the timing flag on, both times are reported too. */
  private recordTimes(physicsMs: number, drawMs: number, atRung: boolean): void {
    const report = this.report
    if (report) {
      report.physics.record(physicsMs)
      report.draw.record(drawMs)
      if (++report.count >= REPORT_FRAMES) {
        console.debug(`[timing] ${TAG} frames`, {
          physics: summarise(report.physics.samples(), FRAME_BUDGET_MS),
          draw: summarise(report.draw.samples(), FRAME_BUDGET_MS),
          rung: this.quality.rung,
        })
        report.physics.reset()
        report.draw.reset()
        report.count = 0
      }
    }
    if (!atRung) return
    this.qualityWindow.record(drawMs)
    if (++this.qualityCount < MIN_SAMPLES) return
    const next = qualityStep(this.qualityWindow.samples(), this.quality)
    this.qualityWindow.reset()
    this.qualityCount = 0
    const changed = next.rung !== this.quality.rung
    const ratioBefore = this.pixelRatio()
    this.quality = next
    if (!changed) return
    console.debug(`[${TAG}] quality rung`, { rung: next.rung, glow: next.glow, pixelRatioCap: next.pixelRatioCap })
    // Older times were drawn the old way.
    if (report) {
      report.physics.reset()
      report.draw.reset()
      report.count = 0
    }
    if (this.pixelRatio() !== ratioBefore) {
      // Sizing the canvas clears it, so it must be drawn again, even at rest.
      this.layer?.resize(this.camera.width, this.camera.height, this.pixelRatio())
      this.requestDraw()
    }
  }

  render() {
    const central = this.phase === 'ready' ? this.central() : undefined
    const candidate = this.phase === 'ready' && this.homeCandidateId ? this.nodeById(this.homeCandidateId) : undefined
    const offer = candidate && candidate.relationType !== 'central' ? getString('home-make', { word: candidate.word }) : null
    return html`
      <div class="stage" tabindex="0" role="application" aria-label=${getString('graph-label')} aria-describedby="graph-keys"></div>
      <span id="graph-keys" class="hidden-text">${getString('graph-keys')}</span>
      ${central
        ? html`<button class="return" type="button" @click=${this.onReturn}>${getString('graph-return', { word: central.word })}</button>`
        : nothing}
      ${offer
        ? html`<button class="make-home" type="button" title=${offer} aria-label=${offer} @click=${this.onMakeHome}>
            <span><svg aria-hidden="true" viewBox="0 0 20 14" width="18" height="13"><path d="M2 12.5V3.5l4 4 4-6 4 6 4-4v9z" /></svg></span>
          </button>`
        : nothing}
      ${offer && this.pickerReach !== null
        ? html`<mf-reach-picker class="reach-beside" plate .reach=${this.pickerReach}
            @focusin=${this.onPickerFocusIn} @focusout=${this.onPickerFocusOut}></mf-reach-picker>`
        : nothing}
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'mf-force-graph': MfForceGraph
  }
}
