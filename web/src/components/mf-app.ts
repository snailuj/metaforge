import { LitElement, html, css, nothing, svg, type PropertyValues } from 'lit'
import { customElement, state } from 'lit/decorators.js'
import { lookupWord, lookupWords, MAX_LOOKUP_WORDS, ApiError, fetchSavedForest, fetchSavedForests, streamForest, ForestError, type ForestErrorKind } from '@/api/client'
import { transformLookupToGraph, mergeExpansion, recentreGraph, mergeGlimpse, MAX_WORDS_PER_GLIMPSE, addedNodes, solidify, relationReach, resolveEndpoint } from '@/graph/transform'
import {
  composeForest, fadeMarks, forestToGraph, litPaths, nextFadeEnd, normaliseWord, streamMarks, FOREST_FADE_MS,
  type ForestGraph, type ForestNodePool, type ForestOverlay, type ForestTarget, type StreamMarks,
} from '@/graph/forest'
import { initialForestState, inFlight, readingStored, reduceForestApp, refusalSeconds, litTarget, sameTarget, type AppForestEvent, type ForestState, type StreamPath } from '@/forest/state'
import { initialProgress, isBusy, nearbyProgress, reduceProgress, type ProgressEvent, type ProgressState } from '@/progress/model'
import { holdGraphEnabled, reachSetting, storeReach, type Reach } from '@/lib/settings'
import { startTimer } from '@/lib/timing'
import { rememberedOpen, type MfProgressPanel } from './mf-progress-panel'
import { computeCrossLinks } from '@/graph/cross-links'
import { DEFAULT_HIDDEN_RELATIONS, HOME_HASH, MAX_LINK_WORDS, buildLink, isHomeHash, isPlainLink, parseLink, sameLink, type LinkState, type ParsedLink } from '@/graph/deep-link'
import { arrivalBatch, ARRIVAL_WINDOW_MS } from '@/graph/batch'
import { initStrings, getString } from '@/lib/strings'
import { Deadline } from '@/lib/deadline'
import { StringsController } from '@/lib/strings-controller'
import type { ForestResponse, LookupResult } from '@/types/api'
import type { GraphData, GraphNode, Rarity, RelationType } from '@/graph/types'
import type { MfToast, ToastTone } from './mf-toast'
import type { MfUndoToast } from './mf-undo-toast'
import type { MfForceGraph } from './mf-force-graph'

// Import components so they register
import './mf-nav-header'
import './mf-search-bar'
// The graph and its physics load as their own chunk; the search bar and results
// render without waiting. Lit keeps properties set on <mf-force-graph> before the
// element upgrades. A failed load shows the error banner (graphFailed); the
// thesaurus still works.
type GraphLoad = { ok: true } | { ok: false; error: unknown }
const graphLoaded: Promise<GraphLoad> = import('./mf-force-graph').then(
  (): GraphLoad => ({ ok: true }),
  (error: unknown): GraphLoad => ({ ok: false, error }),
)
import './mf-results-panel'
import './mf-forest-panel'
import './mf-progress-panel'
import './mf-lookup-overlay'
import './mf-toast'
import './mf-undo-toast'
import './mf-error-banner'
import './mf-word-offer'
import { parseWordList, wordForDay } from '@/lib/word-of-the-day'
import wordListText from '@/lib/word-of-the-day.txt?raw'

type AppState = 'idle' | 'loading' | 'ready' | 'error'

/** Everything Back or Forward needs to put a browse view back on screen. */
interface ViewSnapshot {
  word: string
  result: LookupResult
  graph: GraphData
  expanded: ReadonlyMap<string, LookupResult>
  lastClickedId: string | null
  forestWord: string
  glimpsed: ReadonlyMap<string, LookupResult>
  fillTargets: FillTargets
  thirdLevelAdded: ReadonlyMap<string, number>
  unmerged: ReadonlySet<string>
}

/** A word owed a glimpse: how many lookups from the word the user searched or
 *  clicked it is (level 1 is that word's own synonyms), and which word that was. */
interface FillEntry { level: number; origin: string }
/** A word owed a glimpse, with the queue entry that owes it. */
interface GlimpseJob { node: GraphNode; entry: FillEntry }
type FillTargets = ReadonlyMap<string, FillEntry>

// Views kept for Back/Forward; older entries fall back to a fresh lookup.
const MAX_VIEWS = 50
const UNDO_TOAST_MS = 6000
// Every nearby word due a glimpse goes in one request (up to MAX_LOOKUP_WORDS
// words); a couple of requests at a time keeps the API and the layout calm
// while the waves stream in.
const MAX_GLIMPSE_BATCHES = 2
// Tuning constant, to be tuned after staging is timed: the most words the
// level-2 glimpses of one search or click may add before its other level-2
// words stop being looked up.
const THIRD_LEVEL_CAP = 150
const LINK_TOAST_MS = 5000

/** How one step of opening a link ended: it came back, it could not, or the visitor started something else. */
type ReplayStep = 'done' | 'missed' | 'stopped'
/** A replay in progress: the graph it builds on and its own token. */
interface ReplayRun { gen: number; token: number }
// Forest events that are the visitor's own move; hover, focus and select only look.
const FOREST_MOVES: ReadonlySet<string> = new Set(['forge', 'show-stored', 'cancel', 'set-max-hops', 'browse'])
// The phone layout (forest bottom sheet) applies at this width and below.
const PHONE_MAX_WIDTH = 768
const SOURCE_URL = 'https://github.com/snailuj/metaforge'
// GitHub's own mark (Primer Octicons mark-github, MIT), path unmodified.
const GITHUB_MARK = 'M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z'

// Line icons for the link control, drawn on a 24-unit grid with round strokes.
const LINK_ICON = svg`<path d="M10 14l4-4"/><path d="M11 6.6l1.5-1.5a3.9 3.9 0 0 1 5.5 5.5l-1.5 1.5"/><path d="M13 17.4l-1.5 1.5a3.9 3.9 0 0 1-5.5-5.5l1.5-1.5"/>`
const SHARE_ICON = svg`<path d="M12 15V3.5"/><path d="M8 7.5l4-4 4 4"/><path d="M8.5 11H6.5a1.5 1.5 0 0 0-1.5 1.5v6A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-6a1.5 1.5 0 0 0-1.5-1.5h-2"/>`

/** The paths a streaming request has drawn, or null when nothing streams. */
/** Owe each of a search's or click's words a glimpse, at level 1. A word already
 *  owed at a further level moves up to level 1; one already at level 1 stays. */
function queueChildren(targets: FillTargets, children: readonly string[], origin: string): FillTargets {
  const next = new Map(targets)
  for (const id of children) {
    if ((next.get(id)?.level ?? Infinity) > 1) next.set(id, { level: 1, origin })
  }
  return next
}

/** A glimpse of `done` has landed: drop it from the queue and owe each full
 *  word it added a glimpse one level further out. Ghosts are never owed one. */
function queueGlimpsed(targets: FillTargets, done: string, entry: FillEntry, added: readonly GraphNode[]): FillTargets {
  const next = new Map(targets)
  next.delete(done)
  for (const n of added) {
    if (!n.ghost && !next.has(n.id)) next.set(n.id, { level: entry.level + 1, origin: entry.origin })
  }
  return next
}

function streamPaths(s: ForestState): Readonly<Record<string, StreamPath>> | null {
  return s.request.kind === 'streaming' ? s.request.paths : null
}

/** Spend one place of an origin's level-2 room for this wave; false when none is left. */
function takeLevel2Room(room: Map<string, number>, origin: string, initial: () => number): boolean {
  const left = room.get(origin) ?? initial()
  room.set(origin, left - 1)
  return left > 0
}

@customElement('mf-app')
export class MfApp extends LitElement {
  // Renders before the strings file loads; re-render when it does.
  protected readonly strings = new StringsController(this)

  static styles = css`
    :host {
      display: block;
      width: 100vw;
      /* dvh tracks the visual viewport (shrinks when mobile browser toolbar appears),
         so the app never extends behind the toolbar. Falls back to 100vh on older
         browsers where dvh is unsupported — acceptable static degradation. */
      height: 100dvh;
      position: relative;
      overflow: hidden;
      background: var(--colour-bg-primary, #1a1a2e);
      /* The header's height until it is measured; mf-app then publishes the real
         one, which grows when the search wraps. Everything under it is placed from it. */
      --header-block-size: 3.5rem;
    }

    /* The header's middle column; the link control is placed from its end edge. */
    .search-container {
      position: relative;
    }

    /* Copy link sits just past the search box's end edge, so the box stays
       centred over the filters. Below 1024px it shows only its icon (the word
       stays as its name); on phones it joins the search row. */
    .link-button {
      position: absolute;
      inset-block-start: 50%;
      inset-inline-start: calc(100% + var(--space-sm, 0.5rem));
      transform: translateY(-50%);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: var(--space-sm, 0.5rem);
      min-inline-size: 2.75rem;
      block-size: 2.75rem;
      padding-block: 0;
      padding-inline: var(--space-sm, 0.5rem) var(--space-md, 1rem);
      background: var(--colour-panel-deep);
      border: var(--hud-border);
      border-radius: var(--hud-radius, 4px);
      backdrop-filter: blur(8px);
      color: var(--colour-text-secondary);
      font-family: var(--font-body, serif);
      font-size: 1rem;
      white-space: nowrap;
      cursor: pointer;
    }

    .link-button:hover {
      color: var(--colour-text-primary);
      border-color: var(--colour-accent-gold-dim);
    }

    .link-button:focus-visible {
      color: var(--colour-text-primary);
      outline: 2px solid var(--colour-accent-gold);
      outline-offset: 2px;
    }

    .link-button[aria-disabled='true'] {
      cursor: progress;
      opacity: 0.6;
    }

    .link-button .icon {
      inline-size: 1.25rem;
      block-size: 1.25rem;
      flex: none;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.6;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    @media (prefers-reduced-motion: no-preference) {
      .link-button { transition: color 0.15s ease, border-color 0.15s ease; }
    }

    @media (max-width: 1023px) {
      .link-button { padding-inline: 0; }
      .link-label {
        position: absolute;
        inline-size: 1px;
        block-size: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
    }

    @media (max-width: 768px) {
      .search-container.has-link {
        display: flex;
        align-items: center;
        gap: var(--space-sm, 0.5rem);
      }
      .search-container.has-link mf-search-bar {
        flex: 1;
        min-inline-size: 0;
      }
      .link-button {
        position: static;
        flex: none;
        transform: none;
      }
    }

    mf-force-graph {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      z-index: 1;
    }

    mf-results-panel {
      z-index: 20;
    }

    /* The activity panel sits bottom right, under the forest panel: the forest
       panel keeps clear of its button, and of the whole panel while it is open. */
    :host {
      --progress-panel-max: 16rem;
    }

    mf-forest-panel {
      --progress-reserve: calc(2.75rem + var(--space-md, 1rem));
    }

    mf-forest-panel.progress-open {
      --progress-reserve: calc(var(--progress-panel-max) + 2.75rem + 2 * var(--space-md, 1rem));
    }

    /* Phone: the forest is a bottom sheet (z 25). An opened results panel
       slides over it; closing it uncovers the sheet again. */
    @media (max-width: 768px) {
      mf-results-panel {
        z-index: 26;
      }
    }

    /* GitHub's mark as a link to the repository, which its brand rules allow.
       Those rules forbid recolouring or reshaping it: white on the dark UI,
       no words joined to it. At the end of the header on a wide screen; on a
       phone (.floating) it rides above the forest sheet, bottom left, under the
       results panel (z 10) so it never covers a control. */
    .source-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      inline-size: 2.75rem;
      block-size: 2.75rem;
      border-radius: var(--hud-radius, 4px);
      color: #fff;
    }

    .source-link svg { fill: currentColor; }

    .source-link:hover { background: var(--colour-panel-deep); }

    .source-link:focus-visible {
      outline: 2px solid var(--colour-accent-gold);
      outline-offset: 2px;
    }

    .source-link.floating {
      position: absolute;
      z-index: 5;
      inset-inline-start: var(--space-sm, 0.5rem);
      inset-block-end: calc(var(--forest-sheet-height, 0px) + env(safe-area-inset-bottom, 0px));
    }


    .status-message {
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      color: var(--colour-text-muted, #6b6560);
      font-family: var(--font-body, serif);
      font-size: 1.1rem;
      text-align: center;
      z-index: 5;
    }

    .error-message {
      color: #c47a7a;
    }

    .loading-ring {
      width: 40px;
      height: 40px;
      border: 3px solid var(--colour-accent-gold-dim, rgba(212, 175, 55, 0.3));
      border-top-color: var(--colour-accent-gold, #d4af37);
      border-radius: 50%;
      animation: spin 1s linear infinite;
      margin: 0 auto var(--space-md, 1rem);
    }

    @keyframes spin {
      to { transform: rotate(360deg); }
    }

    .rarity-filters {
      position: absolute;
      top: calc(var(--header-block-size) + var(--space-sm, 0.5rem));
      left: 50%;
      transform: translateX(-50%);
      display: flex;
      gap: var(--space-sm, 0.5rem);
      z-index: 15;
    }

    /* The Undo toast sits in the slot under the filters. */
    :host {
      --recentre-slot-top: calc(var(--header-block-size) + 2.75rem);
    }

    mf-undo-toast {
      position: absolute;
      top: var(--recentre-slot-top);
      left: 50%;
      transform: translateX(-50%);
      bottom: auto;
    }

    .rarity-toggle {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 0.75rem;
      color: var(--colour-text-secondary, #a89f94);
      cursor: pointer;
    }

    .rarity-toggle.common { color: #8bb89a; }
    .rarity-toggle.common input { accent-color: #8bb89a; }
    .rarity-toggle.unusual { color: #c4956a; }
    .rarity-toggle.unusual input { accent-color: #c4956a; }
    .rarity-toggle.rare { color: #a88bc4; }
    .rarity-toggle.rare input { accent-color: #a88bc4; }

    .banner-container {
      position: absolute;
      top: var(--header-block-size);
      left: 0;
      width: 100%;
      z-index: 40;
    }
  `

  @state() private appState: AppState = 'idle'
  // The empty page's word-of-the-day offer; it goes for good once the visitor types.
  private readonly wordOfTheDay = wordForDay(parseWordList(wordListText), new Date())
  @state() private typed = false
  private handleTyping = () => { this.typed = true }
  @state() private result: LookupResult | null = null
  @state() private graphData: GraphData = { nodes: [], links: [] }
  @state() private errorMessage = ''
  // Set when the graph cannot start. Kept apart from errorMessage, which each lookup clears: no lookup brings the graph back.
  @state() private graphError = ''
  @state() private showCommon = true
  @state() private showUnusual = true
  @state() private showRare = true
  @state() private viewportWidth = window.innerWidth
  // A copy or share is under way: the link control takes no second press.
  @state() private linkBusy = false
  // Metaphor forest. forestState is the whole UI state machine (forest/state.ts);
  // the rest is derived from it or is an effect handle.
  @state() private forestState: ForestState = initialForestState()
  @state() private forestOverlay: ForestOverlay | null = null
  @state() private forestLit: ReadonlySet<string> | null = null
  private forestGraph: ForestGraph | null = null
  private forestAbort: AbortController | null = null
  /** Wall clock for the ceiling's wait; a field, so a test can move it. */
  private now: () => number = () => Date.now()
  // Frees Forge once the spending ceiling the server named has lifted.
  private readonly ceiling = new Deadline(() => {
    console.info('[forest] the ceiling has lifted, Forge works again')
    this.dispatchForest({ type: 'ceiling-lifted', seq: this.forestState.seq })
  }, () => this.now())
  private savedAbort: AbortController | null = null
  private forestLitTarget: ForestTarget | null = null
  // Streaming: the marks drawn beyond the latest snapshot (pending, kept or
  // fading), the timer that ends the next fade, and the node objects for the
  // committed word, reused so nodes keep their positions as the forest grows.
  private forestMarks: StreamMarks = { nodes: new Map(), links: new Map() }
  private forestFadeTimer: ReturnType<typeof setTimeout> | null = null
  private forestPool: ForestNodePool = new Map()
  // The activity log (progress/model.ts) and whether its panel is open, which
  // the forest panel makes room for.
  @state() private progress: ProgressState = initialProgress()
  @state() private progressOpen = rememberedOpen()
  // Hidden setting (lib/settings.ts), read once: hold the graph still during arrivals.
  private readonly holdGraph = holdGraphEnabled()

  private currentWord = ''
  private lookupId = 0
  // Bumped whenever the graph is replaced wholesale, so an expansion that
  // resolves afterwards is dropped instead of merged into the wrong graph.
  private graphGen = 0
  // The thesaurus graph on screen (the lookup plus every expansion the user
  // has clicked open); the forest is overlaid on it to give graphData.
  private thesaurusGraph: GraphData = { nodes: [], links: [] }
  // Node ids whose relations are on the graph, and those still being fetched.
  // Each expanded node's lookup (the source's included) is kept, so a
  // re-click never refetches and Re-Centre can show its results at once.
  private expanded: ReadonlyMap<string, LookupResult> = new Map()
  private expanding = new Set<string>()
  // Words in `expanded` whose own relations were never merged onto the graph:
  // a Re-Centre records the new home there without opening it. A link leaves
  // them out of `open`, so opening it does not add words the home never had.
  private unmerged: ReadonlySet<string> = new Set()
  // The token of the link replay now running, or null. The visitor's own moves
  // (search, click, home move, forest, Back, a typed link) and a newer link clear
  // it, and every replay step checks it, so a replay never undoes the visitor.
  // While it is set, the address bar keeps the incoming link untouched.
  private activeReplay: number | null = null
  private replaySeq = 0
  private settleWaiters: Array<{ gen: number; resolve: () => void }> = []
  /** Words showing the loading ring on the graph: being opened, or being looked up to become the home. */
  @state() private loadingIds: ReadonlySet<string> = new Set()
  // Every word a search or click adds is owed a glimpse of its own synonyms
  // (fillTargets, with its level), and each full word a glimpse adds is owed
  // one a level further out, while the level is below the reach. glimpsed holds
  // each word's lookup once drawn, reused if the word is clicked. Only visible
  // words are glimpsed.
  private glimpsed: ReadonlyMap<string, LookupResult> = new Map()
  private fillTargets: FillTargets = new Map()
  // Words that level-2 glimpses have added, per search or click, against the cap.
  private thirdLevelAdded: ReadonlyMap<string, number> = new Map()
  private thirdLevelCap = THIRD_LEVEL_CAP
  /** How many levels of synonyms a search or click loads; global, and kept across visits. */
  @state() private reach: Reach = reachSetting()
  private filling = new Set<string>()
  private fillFailed = new Set<string>()
  // Glimpse requests in flight, by the graph generation that sent them: a request
  // sent before a new search keeps its own count and never holds a slot in the new graph.
  private glimpseBatchesInFlight = new Map<number, number>()
  // Glimpses merge into thesaurusGraph at once but reach the graph in batches, so
  // a wave of them reheats the layout once. Any other recomposition carries them.
  private glimpseBatch = arrivalBatch(ARRIVAL_WINDOW_MS, () => this.recomposeGraph())
  @state() private hiddenRelations: ReadonlySet<RelationType> = DEFAULT_HIDDEN_RELATIONS
  // The node a Re-Centre would centre on: the last one clicked.
  @state() private lastClickedId: string | null = null
  // Back/Forward: every history entry the app makes carries a view id, and the
  // view on screen is saved under its id whenever the app leaves it.
  private viewId = ''
  // The word in the view's URL. Not currentWord, which a lookup sets as soon
  // as it starts, while the old view is still on screen.
  private viewWord = ''
  private viewSeq = 0
  // Ids outlive a page load in history.state, so they must not repeat across loads.
  private readonly viewPrefix = Date.now().toString(36)
  private views = new Map<string, ViewSnapshot>()

  private hiddenRarities: Set<Rarity> = new Set()
  // The forest sheet's height on a phone, published as --forest-sheet-height so
  // the bottom-corner controls sit above it.
  @state() private graphCover: { top: number; bottom: number } = { top: 0, bottom: 0 }
  private forestSheetObserver: ResizeObserver | null = null
  private headerObserver: ResizeObserver | null = null
  private observedSheet: Element | null = null
  private handleResize = () => { this.viewportWidth = window.innerWidth }

  protected firstUpdated(): void {
    this.observeHeader()
  }

  /** The header grows when its search wraps (a narrow phone, a zoomed page);
   *  what sits under it is placed from --header-block-size and moves with it. */
  private observeHeader(): void {
    const header = this.shadowRoot?.querySelector('mf-nav-header')
    if (!header || this.headerObserver || typeof ResizeObserver === 'undefined') return
    this.headerObserver = new ResizeObserver(this.syncHeaderHeight)
    this.headerObserver.observe(header)
  }

  private syncHeaderHeight = (): void => {
    const header = this.shadowRoot?.querySelector('mf-nav-header')
    if (!header) return
    this.style.setProperty('--header-block-size', `${Math.round(header.getBoundingClientRect().height)}px`)
    this.syncForestSheetHeight() // on a phone the graph frames clear of the header
  }

  protected updated(changed: PropertyValues): void {
    if (changed.has('progress')) this.releaseSettled()
    const linkInputs = ['hiddenRelations', 'showCommon', 'showUnusual', 'showRare', 'forestState']
    if (linkInputs.some(k => changed.has(k))) this.syncLink()
    const sheet = this.shadowRoot?.querySelector('mf-forest-panel') ?? null
    if (sheet !== this.observedSheet) {
      this.forestSheetObserver?.disconnect()
      this.forestSheetObserver = null
      this.observedSheet = sheet
      if (sheet && typeof ResizeObserver !== 'undefined') {
        this.forestSheetObserver = new ResizeObserver(this.syncForestSheetHeight)
        this.forestSheetObserver.observe(sheet)
      }
      this.syncForestSheetHeight()
    } else if (changed.has('viewportWidth') || changed.has('appState')) {
      // appState: the filters appear once a word is ready, which moves the covered top.
      this.syncForestSheetHeight()
    }
  }

  private syncForestSheetHeight = (): void => {
    const sheet = this.observedSheet ?? this.shadowRoot?.querySelector('mf-forest-panel')
    const phone = this.phone
    const height = sheet && phone ? Math.round(sheet.getBoundingClientRect().height) : 0
    this.style.setProperty('--forest-sheet-height', `${height}px`)
    // A dragged sheet moves every frame; the camera re-frames once it settles
    // (mf-forest-sheet-settle calls this again).
    if (sheet?.hasAttribute('dragging')) return
    // On a phone the header and filters cover the graph's top and the sheet its bottom: the graph frames clear of both.
    const bar = this.shadowRoot?.querySelector('.rarity-filters') ?? this.shadowRoot?.querySelector('mf-nav-header')
    const top = bar && phone ? Math.max(0, Math.round(bar.getBoundingClientRect().bottom - this.getBoundingClientRect().top)) : 0
    if (top !== this.graphCover.top || height !== this.graphCover.bottom) this.graphCover = { top, bottom: height }
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has('showCommon') || changed.has('showUnusual') || changed.has('showRare')) {
      const hidden = new Set<Rarity>()
      if (!this.showCommon) hidden.add('common')
      if (!this.showUnusual) hidden.add('unusual')
      if (!this.showRare) hidden.add('rare')
      this.hiddenRarities = hidden
      this.pumpGlimpses() // words a rarity hid may now be shown
    }
  }
  private readonly onReachChange = (e: Event): void => this.handleReachChange(e as CustomEvent<{ reach: Reach }>)

  async connectedCallback(): Promise<void> {
    super.connectedCallback()
    if (this.hasUpdated) this.observeHeader() // connected again after a disconnect
    this.addEventListener('mf-reach-change', this.onReachChange) // a reach picker anywhere inside bubbles it here
    void graphLoaded.then(load => { if (!load.ok) this.graphFailed(load.error) })
    await initStrings()

    // A link with only a word is a plain search; anything more is a recipe to replay.
    const link = parseLink(window.location.hash)
    if (link && isPlainLink(link)) this.doLookup(link.home, { history: 'replace' })
    else if (link) void this.openLink(link)

    window.addEventListener('popstate', this.handlePopState)
    window.addEventListener('hashchange', this.handleHashChange)
    window.addEventListener('resize', this.handleResize)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    this.removeEventListener('mf-reach-change', this.onReachChange)
    this.forestSheetObserver?.disconnect()
    this.forestSheetObserver = null
    this.observedSheet = null
    this.headerObserver?.disconnect()
    this.headerObserver = null
    window.removeEventListener('popstate', this.handlePopState)
    window.removeEventListener('hashchange', this.handleHashChange)
    window.removeEventListener('resize', this.handleResize)
    if (this.forestFadeTimer) clearTimeout(this.forestFadeTimer)
    this.forestFadeTimer = null
    this.ceiling.clear()
    this.glimpseBatch.cancel()
  }

  // The browser already made the entry (a typed URL, or Back to an entry the
  // app holds no view for), so the lookup takes it over rather than pushing.
  // The front page's address (or none) shows the front page in that entry.
  private handleHashChange = () => {
    if (isHomeHash(window.location.hash)) {
      if (this.appState !== 'idle') this.goHome('keep')
      return
    }
    const link = parseLink(window.location.hash)
    if (!link || sameLink(link, this.currentLink())) return
    this.stopReplay('the address changed')
    if (!isPlainLink(link)) void this.openLink(link)
    else if (link.home !== this.currentWord) this.doLookup(link.home, { history: 'replace' })
    else this.syncLink() // the word on screen, typed without its opened words: the bar shows them again
  }

  /** Back/Forward onto an entry whose view is still in memory: put it back as
   *  it was left. Anything else falls through to the hashchange lookup. */
  private handlePopState = () => {
    this.stopReplay('Back or Forward')
    // history.state is the popped entry's state, the same object as e.state.
    const id = (history.state as { mfView?: unknown } | null)?.mfView
    const snapshot = typeof id === 'string' ? this.views.get(id) : undefined
    if (!snapshot) {
      console.debug('[mf-app] popstate without a held view', { id })
      return
    }
    this.saveView()
    this.restoreView(id as string, snapshot)
  }

  /** The header's link to the front page. Already there, it does nothing. A
   *  search or link still loading from the front page's own entry keeps that entry. */
  private handleHome = (): void => {
    if (this.appState === 'idle') {
      console.debug('[mf-app] the front page is already showing')
      return
    }
    this.goHome(isHomeHash(window.location.hash) ? 'keep' : 'push')
  }

  /** Show the empty front page. Whatever was loading or replaying for the view
   *  left stops, and that view is kept so Back (or Forward) restores it. 'push'
   *  gives the front page its own entry; 'keep' leaves the entry the browser made. */
  private goHome(entry: 'push' | 'keep'): void {
    // A view still being rebuilt from a link is not kept half-built: Back to its entry replays the link whole.
    if (!this.replaying) this.saveView()
    this.stopReplay('the front page')
    ++this.lookupId // a lookup in flight belonged to the view being left
    ++this.graphGen // so did every glimpse, opened word and home move
    this.viewId = ''
    this.viewWord = ''
    this.currentWord = ''
    this.result = null
    this.thesaurusGraph = { nodes: [], links: [] }
    this.expanded = new Map()
    this.expanding = new Set()
    this.unmerged = new Set()
    this.glimpsed = new Map()
    this.fillTargets = new Map()
    this.thirdLevelAdded = new Map()
    this.filling = new Set()
    this.fillFailed = new Set()
    this.lastClickedId = null
    this.loadingIds = new Set()
    this.errorMessage = ''
    this.appState = 'idle'
    this.undoToast?.hide()
    this.dispatchForest({ type: 'word-committed', word: '' }) // aborts a forest being forged
    this.reportProgress({ type: 'view-restored', keepForest: false }) // the activity log starts empty
    this.recomposeGraph()
    if (entry === 'push') history.pushState(null, '', HOME_HASH)
    console.info('[mf-app] front page', { entry })
  }

  private saveView(): void {
    if (!this.viewId || !this.result) return
    this.views.delete(this.viewId) // re-insert so eviction drops the least recent
    this.views.set(this.viewId, {
      word: this.viewWord,
      result: this.result,
      graph: this.thesaurusGraph,
      expanded: this.expanded,
      lastClickedId: this.lastClickedId,
      forestWord: this.forestState.word,
      glimpsed: this.glimpsed,
      fillTargets: this.fillTargets,
      thirdLevelAdded: this.thirdLevelAdded,
      unmerged: this.unmerged,
    })
    while (this.views.size > MAX_VIEWS) {
      const oldest = this.views.keys().next().value as string
      this.views.delete(oldest)
      console.debug('[mf-app] evicted view', { id: oldest })
    }
  }

  /** Give the view now on screen its own history entry: a new one, or the
   *  current entry when the browser has already made it. */
  private enterView(word: string, mode: 'push' | 'replace'): void {
    this.viewId = `${this.viewPrefix}-${++this.viewSeq}`
    this.viewWord = word
    // Mid-replay the bar keeps the whole incoming link, so a reload loses nothing.
    const url = this.replaying ? window.location.hash
      : this.linkState() ? buildLink(this.linkState()!).hash : `#/word/${encodeURIComponent(word)}`
    if (mode === 'push') history.pushState({ mfView: this.viewId }, '', url)
    else history.replaceState({ mfView: this.viewId }, '', url)
  }

  private restoreView(id: string, v: ViewSnapshot): void {
    ++this.lookupId // a lookup still in flight belonged to the view being left
    ++this.graphGen
    this.viewId = id
    this.viewWord = v.word
    this.currentWord = v.word
    this.result = v.result
    this.thesaurusGraph = v.graph
    this.expanded = v.expanded
    this.expanding = new Set()
    this.unmerged = v.unmerged
    this.glimpsed = v.glimpsed
    this.fillTargets = v.fillTargets
    this.thirdLevelAdded = v.thirdLevelAdded
    this.filling = new Set()
    this.fillFailed = new Set()
    this.lastClickedId = v.lastClickedId
    this.appState = 'ready'
    this.errorMessage = ''
    this.undoToast?.hide()
    this.dispatchForest({ type: 'word-committed', word: v.forestWord })
    this.reportProgress({ type: 'view-restored', keepForest: inFlight(this.forestState) })
    this.recomposeGraph()
    console.info('[mf-app] restored view', { id, word: v.word, nodes: v.graph.nodes.length })
    this.pumpGlimpses() // a view left mid-stream picks up where it stopped
    this.syncLink() // the filters and forest are not the view's own, so the entry's address may be stale
    void this.focusSource()
  }

  private get undoToast(): MfUndoToast | null {
    return this.shadowRoot?.querySelector('mf-undo-toast') ?? null
  }

  /** Fly the camera to the source node once the graph has the new data. */
  private async focusSource(): Promise<void> {
    await this.updateComplete
    const source = this.thesaurusGraph.nodes.find(n => n.relationType === 'central')
    const graph = this.shadowRoot?.querySelector('mf-force-graph') as Pick<MfForceGraph, 'focusNode' | 'updateComplete'> | null
    if (!source || !graph) return
    // The graph's module loads lazily. If it failed, the element is never
    // defined, so waiting for that alone would wait for ever.
    const defined = await Promise.race([customElements.whenDefined('mf-force-graph').then(() => true), graphLoaded.then(load => load.ok)])
    if (!defined) return
    await graph.updateComplete // it takes the new nodes in its own update
    graph.focusNode(source.id)
  }

  /** Make the last-clicked node the source. Every node stays where it is; the
   *  camera, search box and results move to it, and Back undoes it.
   *  `replay` (opening a link) takes over the current history entry and offers no Undo.
   *  Resolves true when the home moved. */
  private async recentre(nodeId: string | null = this.lastClickedId, { replay = false } = {}): Promise<boolean> {
    const node = this.thesaurusGraph.nodes.find(n => n.id === nodeId)
    if (!node || node.relationType === 'central') return false
    const gen = this.graphGen
    let result = this.expanded.get(node.id)
    const opened = !!result
    // A word not opened yet is looked up first: it shows the loading ring meanwhile.
    this.markLoading(node.id, !result)
    try {
      result ??= await lookupWord(node.word)
    } catch (err) {
      this.markLoading(node.id, false)
      console.warn('[mf-app] re-centre lookup failed', { nodeId: node.id, word: node.word }, err)
      const toast = this.shadowRoot?.querySelector('mf-toast') as MfToast | null
      toast?.show(getString('recentre-failed', { word: node.word }), 4000)
      return false
    }
    this.markLoading(node.id, false)
    if (gen !== this.graphGen) return false // the graph was replaced meanwhile

    if (!replay) this.saveView()
    this.thesaurusGraph = recentreGraph(this.thesaurusGraph, node.id)
    this.expanded = new Map(this.expanded).set(node.id, result)
    if (!opened) this.unmerged = new Set(this.unmerged).add(node.id)
    this.currentWord = node.word
    this.result = result
    this.lastClickedId = null
    this.recomposeGraph()
    this.enterView(node.word, replay ? 'replace' : 'push')
    console.info('[mf-app] re-centred', { word: node.word, nodes: this.thesaurusGraph.nodes.length })
    if (!replay) this.undoToast?.show(getString('undo-recentred', { word: node.word }), UNDO_TOAST_MS)
    await this.focusSource()
    return true
  }

  private handleUndo(): void {
    history.back()
  }

  // --- Deep links: the address bar holds the recipe for the graph on screen ---

  /** The recipe for the graph on screen, or null while there is none. The first
   *  key of `expanded` is the searched word; the others are the words opened
   *  since, in click order. */
  private linkState(): LinkState | null {
    const home = this.thesaurusGraph.nodes.find(n => n.relationType === 'central')?.id
    const keys = [...this.expanded.keys()]
    if (!home || keys.length === 0) return null
    const content = this.forestState.content
    const hiddenRarities = new Set<Rarity>()
    if (!this.showCommon) hiddenRarities.add('common')
    if (!this.showUnusual) hiddenRarities.add('unusual')
    if (!this.showRare) hiddenRarities.add('rare')
    return {
      home, from: keys[0],
      open: keys.slice(1).filter(k => !this.unmerged.has(k)),
      hiddenRelations: this.hiddenRelations, hiddenRarities,
      forestId: content.kind === 'forest' ? content.response.id ?? null : null,
    }
  }

  private currentLink(): ParsedLink | null {
    const state = this.linkState()
    return state ? parseLink(buildLink(state).hash) : null
  }

  /** Bring the address bar up to date without adding a Back entry. */
  private syncLink(): void {
    if (this.replaying) return // the replay writes the link once, at its end
    const state = this.linkState()
    if (!state) return
    const { hash, truncated } = buildLink(state)
    if (truncated) console.warn('[mf-app] the link holds only the first opened words', { open: state.open.length })
    if (hash !== window.location.hash) history.replaceState(history.state, '', hash)
  }

  /** A touch phone with a share sheet shares the link; anything else copies it. */
  private shareSheet(): boolean {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
    return coarse && typeof navigator.share === 'function'
  }

  /** The address that rebuilds the graph on screen, for a Copy link control. */
  currentLinkUrl(): string {
    return this.shareableLink().url
  }

  /** The link to hand over, and whether it had to leave out opened words past the limit. */
  private shareableLink(): { url: string; truncated: boolean } {
    const state = this.linkState()
    const { hash, truncated } = state ? buildLink(state) : { hash: window.location.hash, truncated: false }
    return { url: `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`, truncated }
  }

  private handleLinkButton = async (): Promise<void> => {
    if (this.linkBusy) return
    this.linkBusy = true
    const { url, truncated } = this.shareableLink()
    try {
      const shared = this.shareSheet() && await this.shareLink(url, truncated)
      if (!shared) await this.copyLink(url, truncated)
    } finally {
      this.linkBusy = false
    }
  }

  /** Resolves true once the share sheet has closed, sent or cancelled; false
   *  when it could not open, so the caller copies the link instead. */
  private async shareLink(url: string, truncated: boolean): Promise<boolean> {
    try {
      await navigator.share({ url })
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') {
        console.debug('[mf-app] share sheet closed without sharing')
        return true
      }
      console.warn('[mf-app] the share sheet failed; copying the link instead', err)
      return false
    }
    if (truncated) this.showLinkToast(getString('link-shared-partial', { count: MAX_LINK_WORDS }))
    return true
  }

  /** Never throws: a refused copy, or a page with no clipboard (plain http), ends in the failure alert. */
  private async copyLink(url: string, truncated: boolean): Promise<void> {
    try {
      await navigator.clipboard.writeText(url)
    } catch (err) {
      console.warn('[mf-app] could not copy the link', err)
      this.showLinkToast(getString('link-copy-failed'), 'alert')
      return
    }
    this.showLinkToast(truncated ? getString('link-copied-partial', { count: MAX_LINK_WORDS }) : getString('link-copied'))
  }

  /** Resolves once the nearby words have settled, the moment the graph would
   *  unlock for a person; also when the graph is replaced, so a replay can stop. */
  private settled(gen: number): Promise<void> {
    if (nearbyProgress(this.progress) === null || gen !== this.graphGen) return Promise.resolve()
    return new Promise(resolve => this.settleWaiters.push({ gen, resolve }))
  }

  private get replaying(): boolean {
    return this.activeReplay !== null
  }

  /** End the running replay, if any: its next check sees it is no longer current. */
  private stopReplay(why: string): void {
    if (this.activeReplay === null) return
    console.info('[mf-app] link replay stopped', { why })
    this.activeReplay = null
    for (const w of this.settleWaiters.splice(0)) w.resolve() // a waiting step wakes to find itself stopped
  }

  /** The replay was stopped, superseded, or its graph replaced. */
  private replayStale(run: ReplayRun): boolean {
    return run.gen !== this.graphGen || run.token !== this.activeReplay
  }

  private releaseSettled(): void {
    const calm = nearbyProgress(this.progress) === null
    this.settleWaiters = this.settleWaiters.filter(w => {
      if (!calm && w.gen === this.graphGen) return true
      w.resolve()
      return false
    })
  }

  private applyLinkFilters(hidden: ParsedLink['hidden']): void {
    this.hiddenRelations = hidden?.relations ?? DEFAULT_HIDDEN_RELATIONS
    this.showCommon = !hidden?.rarities.has('common')
    this.showUnusual = !hidden?.rarities.has('unusual')
    this.showRare = !hidden?.rarities.has('rare')
  }

  private showLinkToast(message: string, tone: ToastTone = 'status'): void {
    const toast = this.shadowRoot?.querySelector('mf-toast') as MfToast | null
    toast?.show(message, LINK_TOAST_MS, tone)
  }

  /** Rebuild the graph a link describes: the searched word, each opened word in
   *  order (as a click opens it), the home, then the saved forest. It never
   *  starts a forest, so it cannot spend. A step that cannot come back is
   *  skipped and reported once at the end. */
  private async openLink(link: ParsedLink): Promise<void> {
    const root = link.from ?? link.home
    const open = link.open.filter(w => w !== root)
    console.info('[mf-app] opening link', { root, home: link.home, open: open.length, forest: link.forest })
    this.stopReplay('a newer link')
    const token = ++this.replaySeq
    this.activeReplay = token
    this.applyLinkFilters(link.hidden)
    let rooted = false
    try {
      rooted = await this.doLookup(root, { history: 'replace' })
      if (!rooted) return // the bar keeps the link, not the previous graph's recipe
      const run: ReplayRun = { gen: this.graphGen, token }
      const steps: ReplayStep[] = []
      for (const word of open) {
        steps.push(await this.replayOpen(word, run))
        if (steps.at(-1) === 'stopped') return
      }
      if (link.home !== root) steps.push(await this.replayHome(link.home, run))
      const forest = link.forest === null ? 'done' : await this.replayForest(link.forest, run)
      if (forest === 'stopped' || steps.includes('stopped')) return
      console.info('[mf-app] link opened', { opened: steps.filter(s => s === 'done').length, missed: steps.filter(s => s === 'missed').length, forest })
      if (steps.includes('missed')) this.showLinkToast(getString('deep-link-words-missing'))
      else if (forest === 'missed') this.showLinkToast(getString('deep-link-forest-missing'))
    } finally {
      // A stopped replay leaves the bar to whatever stopped it.
      if (this.activeReplay === token) {
        this.activeReplay = null
        if (rooted) this.syncLink()
      }
    }
  }

  private async replayOpen(word: string, run: ReplayRun): Promise<ReplayStep> {
    await this.settled(run.gen)
    if (this.replayStale(run)) return 'stopped'
    const node = this.thesaurusGraph.nodes.find(n => n.id === word)
    if (!node) {
      console.warn('[mf-app] link word is not nearby, skipped', { word })
      return 'missed'
    }
    if (this.expanded.has(node.id)) return 'done'
    console.debug('[mf-app] replaying open', { word })
    // As a click does: the replay waited for the nearby words to settle, so this word's glimpse is usually held.
    const opened = await this.openNode(node, () => this.glimpsed.get(node.id) ?? lookupWord(node.word))
    if (this.replayStale(run)) return 'stopped'
    return opened ? 'done' : 'missed'
  }

  private async replayHome(home: string, run: ReplayRun): Promise<ReplayStep> {
    await this.settled(run.gen)
    if (this.replayStale(run)) return 'stopped'
    const node = this.thesaurusGraph.nodes.find(n => n.id === home)
    if (!node) {
      console.warn('[mf-app] link home is not nearby, skipped', { home })
      return 'missed'
    }
    if (node.relationType === 'central') return 'done'
    console.debug('[mf-app] replaying home move', { home })
    const moved = await this.recentre(home, { replay: true })
    return this.replayStale(run) ? 'stopped' : moved ? 'done' : 'missed'
  }

  /** Lay the saved forest over the graph, then list the word's saved forests so
   *  Previous and Next start from its place. */
  private async replayForest(id: number, run: ReplayRun): Promise<ReplayStep> {
    let forest: ForestResponse | null
    try {
      forest = await fetchSavedForest(id)
    } catch (err) {
      console.warn('[mf-app] link forest could not be fetched', { id }, err)
      return 'missed'
    }
    if (this.replayStale(run)) return 'stopped'
    // Only a forest of the panel's own word: its saved list, which Previous and Next browse, is that word's.
    if (!forest || normaliseWord(forest.source) !== normaliseWord(this.forestState.word)) {
      console.warn('[mf-app] link forest is gone or is not for the forest word', { id, found: !!forest, word: this.forestState.word })
      return 'missed'
    }
    this.dispatchForest({ type: 'opened', response: forest })
    const shown = this.forestState.content
    if (shown.kind !== 'forest' || shown.response !== forest) return 'missed'
    await this.loadSaved(this.forestState.word, forest.max_hops)
    return 'done'
  }

  private async handleSearch(e: CustomEvent<{ word: string }>) {
    this.stopReplay('a search')
    this.doLookup(e.detail.word)
  }

  /** Double-click: start afresh at the node's word, with Undo on offer. */
  private async handleNodeNavigate(e: CustomEvent<{ id?: string; word: string }>) {
    const node = e.detail
    this.stopReplay('a double-click')
    if (node.word) {
      // Forest words are often phrases the thesaurus lacks; look them up softly.
      const fromForest = !!node.id && !!this.forestOverlay?.byNodeId.has(node.id)
      if (await this.doLookup(node.word, { soft: fromForest })) {
        this.undoToast?.show(getString('undo-started-over', { word: node.word }), UNDO_TOAST_MS)
      }
    }
  }

  /** The home button beside a word: build the graph round that word. */
  private handleNodeHome = (e: CustomEvent<{ id?: string }>): void => {
    this.stopReplay('a home move')
    if (e.detail?.id) this.lastClickedId = e.detail.id
    void this.recentre()
  }

  /** Single click: open the node's own relations onto the graph, keeping the
   *  source and every earlier expansion where they are. */
  private async handleNodeSelect(e: CustomEvent<GraphNode>) {
    const node = e.detail
    this.lastClickedId = node.relationType === 'central' ? null : node.id
    if (node.relationType === 'central') return // does nothing, so it leaves a replay running
    this.stopReplay('a click')
    this.undoToast?.hide() // its offer was about the last home; this click offers a new one
    if (this.expanded.has(node.id) || this.expanding.has(node.id)) {
      console.debug('[mf-app] node already expanded', { nodeId: node.id })
      return
    }

    await this.openNode(node, () => this.glimpsed.get(node.id) ?? lookupWord(node.word))
  }

  /** Open a node's own relations onto the graph, the way a click does. `fetch`
   *  gives its lookup. Resolves true when the relations landed; false when the
   *  lookup failed or the graph was replaced meanwhile. */
  private async openNode(node: { id: string; word: string }, fetch: () => LookupResult | Promise<LookupResult>): Promise<boolean> {
    const gen = this.graphGen
    this.expanding.add(node.id)
    this.markLoading(node.id, true)
    this.reportProgress({ type: 'expansion-started', word: node.word })
    try {
      const got = fetch()
      const result = got instanceof Promise ? await got : got
      if (gen !== this.graphGen) return false // stale — the graph was replaced meanwhile
      this.applyExpansion(node, result)
      return true
    } catch (err) {
      console.warn('[mf-app] second-order expansion failed', { nodeId: node.id, word: node.word }, err)
      if (gen === this.graphGen) this.reportProgress({ type: 'expansion-failed', word: node.word })
      return false
    } finally {
      this.expanding.delete(node.id)
      this.markLoading(node.id, false)
    }
  }

  /** Merge a node's lookup onto the graph: its words turn solid, each is owed a glimpse. */
  private applyExpansion(node: { id: string; word: string }, result: LookupResult): void {
    const nodeId = node.id
    // Words on the graph in full before this click; anything else the click leads to is new to the eye.
    const before = new Set(this.thesaurusGraph.nodes.filter(n => !n.ghost).map(n => n.id))
    const merged = mergeExpansion(this.thesaurusGraph, nodeId, result)
    // Everything the node now leads to is a word this click added: it turns
    // solid, and each is owed its own glimpse.
    const children = merged.links.filter(l => resolveEndpoint(l.source) === nodeId).map(l => resolveEndpoint(l.target))
    this.thesaurusGraph = solidify(merged, [nodeId, ...children])
    this.expanded = new Map(this.expanded).set(nodeId, result)
    this.fillTargets = queueChildren(this.fillTargets, children, nodeId)
    console.debug('[mf-app] expanded node', { nodeId, nodes: this.thesaurusGraph.nodes.length })
    this.reportProgress({ type: 'expansion-done', word: node.word, words: children.length })
    this.recomposeGraph()
    this.pumpGlimpses()
    this.syncLink()
    void this.frameNewWords(nodeId, children.filter(id => !before.has(id)))
  }

  /** Show or clear the loading ring at a word. A new set each time, so the graph sees the change. */
  private markLoading(id: string, on: boolean): void {
    if (this.loadingIds.has(id) === on) return
    const next = new Set(this.loadingIds)
    if (on) next.add(id)
    else next.delete(id)
    this.loadingIds = next
  }

  /** Fly the camera to the words a click just loaded, once the graph has them. With none, the camera stays. */
  private async frameNewWords(clickedId: string, added: readonly string[]): Promise<void> {
    if (added.length === 0) {
      console.debug('[mf-app] the opened word added no new words; the camera stays', { nodeId: clickedId })
      return
    }
    await this.updateComplete
    const graph = this.shadowRoot?.querySelector('mf-force-graph') as Pick<MfForceGraph, 'frameWords' | 'updateComplete'> | null
    if (!graph || typeof graph.frameWords !== 'function') return
    await graph.updateComplete // it takes the new nodes in its own update
    graph.frameWords([clickedId, ...added])
  }

  /** Fetch the glimpses of every owed word the graph shows, in one request per
   *  MAX_LOOKUP_WORDS words and while a request slot is free, and tell the
   *  activity log how many more are waiting for one. */
  private pumpGlimpses(): void {
    if (this.fillTargets.size === 0) {
      this.reportProgress({ type: 'glimpses-waiting', n: 0 })
      return
    }
    let due = this.dueGlimpses()
    while (due.length > 0 && this.freeBatchSlots() > 0) {
      void this.glimpseBatchOf(due.slice(0, MAX_LOOKUP_WORDS))
      due = due.slice(MAX_LOOKUP_WORDS)
    }
    this.reportProgress({ type: 'glimpses-waiting', n: due.length })
  }

  /** The owed words that qualify now, in queue order. */
  private dueGlimpses(): GlimpseJob[] {
    const reach = relationReach(this.thesaurusGraph, this.hiddenRelations)
    const byId = new Map(this.thesaurusGraph.nodes.map(n => [n.id, n]))
    const due: GlimpseJob[] = []
    const room = new Map<string, number>()
    for (const [id, entry] of this.fillTargets) {
      if (entry.level >= this.reach) continue // kept for if the reach is raised
      if (this.glimpsed.has(id) || this.expanded.has(id) || this.filling.has(id) || this.fillFailed.has(id)) continue
      if (reach && !reach.has(id)) continue // hidden: glimpsed if a toggle reveals it
      const node = byId.get(id)
      if (!node || this.hiddenRarities.has(node.rarity ?? 'unusual')) continue
      if (entry.level === 2 && !takeLevel2Room(room, entry.origin, () => this.level2Room(entry.origin))) continue
      due.push({ node, entry })
    }
    return due
  }

  private freeBatchSlots(): number {
    return MAX_GLIMPSE_BATCHES - (this.glimpseBatchesInFlight.get(this.graphGen) ?? 0)
  }

  /** How many more level-2 words of this origin a wave may take. Each can add up
   *  to MAX_WORDS_PER_GLIMPSE words, so those already in flight count at that
   *  most, and the cap bounds what a wave adds, not only what earlier waves did.
   *  Words left over stay queued for a later wave once the real counts are in. */
  private level2Room(origin: string): number {
    let inFlight = 0
    for (const id of this.filling) {
      const e = this.fillTargets.get(id)
      if (e?.level === 2 && e.origin === origin) inFlight++
    }
    const left = this.thirdLevelCap - (this.thirdLevelAdded.get(origin) ?? 0) - inFlight * MAX_WORDS_PER_GLIMPSE
    return Math.ceil(left / MAX_WORDS_PER_GLIMPSE)
  }

  /** Fetch a wave of glimpses in one request and merge them all in one pass. */
  private async glimpseBatchOf(jobs: GlimpseJob[]): Promise<void> {
    const gen = this.graphGen
    let merged = false
    this.glimpseBatchesInFlight.set(gen, (this.glimpseBatchesInFlight.get(gen) ?? 0) + 1)
    for (const { node } of jobs) {
      this.filling.add(node.id)
      this.reportProgress({ type: 'glimpse-started' })
    }
    const stopTimer = startTimer('glimpse-batch')
    try {
      const { results } = await lookupWords(jobs.map(j => j.node.word))
      stopTimer({ words: jobs.length, stale: gen !== this.graphGen })
      if (gen !== this.graphGen) return // stale — the graph was replaced meanwhile
      this.mergeGlimpseBatch(jobs, results)
      merged = true
    } catch (err) {
      console.warn('[mf-app] glimpse failed', { words: jobs.length }, err)
      if (gen === this.graphGen) {
        for (const { node } of jobs) {
          this.fillFailed.add(node.id)
          this.reportProgress({ type: 'glimpse-failed' })
        }
      }
    } finally {
      this.endGlimpseBatch(gen)
      if (gen === this.graphGen) {
        for (const { node } of jobs) this.filling.delete(node.id)
        this.pumpGlimpses()
        if (merged) this.glimpseBatch.arrive(this.filling.size > 0)
      }
    }
  }

  private endGlimpseBatch(gen: number): void {
    const left = (this.glimpseBatchesInFlight.get(gen) ?? 1) - 1
    if (left > 0) this.glimpseBatchesInFlight.set(gen, left)
    else this.glimpseBatchesInFlight.delete(gen)
  }

  /** Merge every result of a landed batch, in the order asked. A word the server
   *  had no entry for is done with nothing: it is kept as an empty lookup, so it
   *  is never asked again, not even after a view restored by Back. */
  private mergeGlimpseBatch(jobs: readonly GlimpseJob[], results: readonly LookupResult[]): void {
    const byWord = new Map(results.map(r => [r.word.trim().toLowerCase(), r]))
    for (const { node, entry } of jobs) {
      const result = byWord.get(node.word.trim().toLowerCase())
      if (!result) console.debug('[mf-app] glimpse missing', { nodeId: node.id, word: node.word })
      this.mergeOneGlimpse(node, entry, result ?? { word: node.word, senses: [] })
      this.reportProgress({ type: 'glimpse-done' })
    }
  }

  private mergeOneGlimpse(node: GraphNode, entry: FillEntry, result: LookupResult): void {
    // A click may have expanded it meanwhile; its lookup is still worth keeping.
    const before = this.thesaurusGraph
    if (!this.expanded.has(node.id)) this.thesaurusGraph = mergeGlimpse(before, node.id, result)
    const added = addedNodes(before, this.thesaurusGraph)
    this.glimpsed = new Map(this.glimpsed).set(node.id, result)
    this.fillTargets = queueGlimpsed(this.fillTargets, node.id, entry, added)
    if (entry.level === 2) {
      this.thirdLevelAdded = new Map(this.thirdLevelAdded).set(entry.origin, (this.thirdLevelAdded.get(entry.origin) ?? 0) + added.length)
    }
  }

  /** Set how far a search or click loads. Words already on the graph stay; the
   *  queue is refilled or paused at once. */
  setReach(reach: Reach): void {
    this.reach = reach
    storeReach(reach)
    console.info('[mf-app] reach', { reach })
    this.pumpGlimpses()
  }

  private handleReachChange(e: CustomEvent<{ reach: Reach }>): void {
    this.setReach(e.detail.reach)
  }

  private handleRelationsChange(e: CustomEvent<{ hidden: ReadonlySet<RelationType> }>): void {
    this.hiddenRelations = e.detail.hidden
    console.debug('[mf-app] hidden relations', { hidden: [...this.hiddenRelations] })
    this.pumpGlimpses()
  }

  private handleWordNavigate(e: CustomEvent<{ word: string }>) {
    this.stopReplay('a word from the results')
    this.doLookup(e.detail.word)
  }

  // --- Metaphor forest ---

  /** Feed one event to the forest state machine, then run what the change
   *  implies: abort a superseded request, start a new one, recompose the graph
   *  when the forest changes, and recompute the lit paths. */
  private dispatchForest(event: AppForestEvent): void {
    const prev = this.forestState
    const next = reduceForestApp(prev, event)
    if (next === prev) return
    this.forestState = next
    this.watchCeiling(prev, next)

    // Any seq move ends the request in flight: Cancel, or a new word.
    if (next.seq !== prev.seq && inFlight(prev)) this.reportProgress({ type: 'forest-ended', outcome: 'cancelled' })
    if (next.seq !== prev.seq && this.forestAbort) {
      console.debug('[forest] aborting superseded request', { word: prev.word, seq: prev.seq })
      this.forestAbort.abort()
      this.forestAbort = null
    }
    if (next.request.kind === 'loading' && next.seq !== prev.seq) void this.startForest(next)
    // A request that ends may have added to the pool (even a cancelled one is
    // kept on the server once paid for), so list it again.
    if (inFlight(prev) && !inFlight(next) && next.content.kind === 'forest') {
      void this.loadSaved(next.word, next.content.response.max_hops)
    } else if (next.word !== prev.word) {
      this.savedAbort?.abort()
      this.savedAbort = null
    }

    if (next.word !== prev.word) {
      // The forest belongs to its word: nothing of the old one fades or is reused.
      this.forestPool = new Map()
      this.forestMarks = { nodes: new Map(), links: new Map() }
    }
    const prevResponse = prev.content.kind === 'forest' ? prev.content.response : null
    const nextResponse = next.content.kind === 'forest' ? next.content.response : null
    const forestChanged = prevResponse !== nextResponse
    const streamChanged = streamPaths(prev) !== streamPaths(next)
    if (forestChanged) this.forestGraph = nextResponse ? forestToGraph(nextResponse, this.forestPool) : null
    if (forestChanged || streamChanged) this.updateStreamMarks()
    const target = litTarget(next)
    if (forestChanged || !sameTarget(target, this.forestLitTarget)) {
      this.forestLitTarget = target
      const lit = this.forestGraph ? litPaths(this.forestGraph, target) : null
      this.forestLit = lit && lit.size > 0 ? lit : null
    }
  }

  /** Time a refusal's wait for as long as that refusal shows. */
  private watchCeiling(prev: ForestState, next: ForestState): void {
    if (next.request === prev.request) return
    const seconds = refusalSeconds(next)
    if (seconds === null) this.ceiling.clear()
    else this.ceiling.set(seconds * 1000)
  }

  private startForest(s: ForestState): Promise<void> {
    return readingStored(s) ? this.readStored(s) : this.runForest(s)
  }

  /** Show the newest forest saved for the word at the chosen steps. Through the
   *  read-only route: the forge route would make a new one, and pay for it, if
   *  the saved one had gone. The activity log is for forging, so it says nothing. */
  private async readStored({ seq, word, maxHops }: ForestState): Promise<void> {
    const controller = new AbortController()
    this.forestAbort = controller
    const fail = (error: ForestErrorKind, retryAfterSeconds: number | null = null) =>
      this.dispatchForest({ type: 'failed', seq, error, retryAfterSeconds })
    try {
      const forests = await fetchSavedForests(word, maxHops, controller.signal)
      const response = forests.find(f => f.endpoints.length > 0)
      console.info('[forest] stored forest read', { word, maxHops, seq, found: !!response })
      if (response) this.dispatchForest({ type: 'settled', seq, response })
      else fail('stored-unavailable')
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      console.warn('[forest] stored forest could not be read', { word, maxHops, seq }, err)
      const known = err instanceof ForestError && (err.kind === 'network' || err.kind === 'busy')
      if (known) fail(err.kind, err.retryAfterSeconds)
      else fail('stored-unavailable')
    } finally {
      if (this.forestAbort === controller) this.forestAbort = null
    }
  }

  private async runForest(s: ForestState): Promise<void> {
    const { seq, word, maxHops } = s
    // A forest already on show means New forest: ask for one the server has
    // not served before rather than a cached one.
    const fresh = s.content.kind === 'forest'
    const controller = new AbortController()
    this.forestAbort = controller
    const started = performance.now()
    console.info('[forest] request', { word, maxHops, seq, fresh })
    this.reportProgress({ type: 'forest-started' })
    try {
      await streamForest(word, maxHops, event => {
        if (seq === this.forestState.seq) this.reportProgress({ type: 'forest-stream', event })
        const ms = Math.round(performance.now() - started)
        if (event.type === 'done') {
          console.info('[forest] response', { word, seq, endpoints: event.forest.endpoints.length, generated: event.forest.stats.generated, ms })
        } else if (event.type === 'error') {
          console.warn('[forest] stream failed', { word, seq, kind: event.kind, ms })
        } else {
          console.debug('[forest] stream event', { seq, type: event.type, path: 'pathId' in event ? event.pathId : undefined, ms })
        }
        this.dispatchForest({ type: 'stream', seq, event })
      }, controller.signal, fresh)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        console.debug('[forest] request aborted', { word, seq })
      } else if (err instanceof ForestError) {
        console.warn('[forest] request failed', { word, seq, kind: err.kind, status: err.status })
        if (seq === this.forestState.seq) this.reportProgress({ type: 'forest-ended', outcome: 'failed' })
        this.dispatchForest({ type: 'failed', seq, error: err.kind, retryAfterSeconds: err.retryAfterSeconds, alternatives: err.alternatives })
      } else {
        console.error('[forest] unexpected failure', { word, seq }, err)
        if (seq === this.forestState.seq) this.reportProgress({ type: 'forest-ended', outcome: 'failed' })
        this.dispatchForest({ type: 'failed', seq, error: 'failed', retryAfterSeconds: null })
      }
    } finally {
      if (this.forestAbort === controller) this.forestAbort = null
    }
  }

  /** List the word's saved forests for browsing. Read-only on the server; a
   *  failure only means there is nothing to browse, so it is logged, not shown. */
  private async loadSaved(word: string, maxHops: number): Promise<void> {
    this.savedAbort?.abort()
    const controller = new AbortController()
    this.savedAbort = controller
    try {
      const forests = await fetchSavedForests(word, maxHops, controller.signal)
      console.debug('[forest] saved forests listed', { word, maxHops, n: forests.length })
      this.dispatchForest({ type: 'saved-loaded', word, maxHops, forests })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      console.warn('[forest] saved forests could not be listed; browsing is off', { word, maxHops }, err)
    } finally {
      if (this.savedAbort === controller) this.savedAbort = null
    }
  }

  /** Recompute the streamed marks from the current paths and snapshot, carry
   *  dropped ones as fading (at once gone under reduced motion), and redraw. */
  private updateStreamMarks(): void {
    const live = streamMarks(streamPaths(this.forestState) ?? {}, this.forestGraph)
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const now = performance.now()
    this.forestMarks = fadeMarks(this.forestMarks, live, this.forestGraph, now, reduce ? 0 : FOREST_FADE_MS)
    if (this.forestFadeTimer) clearTimeout(this.forestFadeTimer)
    this.forestFadeTimer = null
    const end = nextFadeEnd(this.forestMarks)
    if (end !== null) {
      this.forestFadeTimer = setTimeout(() => {
        this.forestFadeTimer = null
        this.updateStreamMarks()
      }, Math.max(0, end - now) + 1)
    }
    this.recomposeGraph()
  }

  private reportProgress(event: ProgressEvent): void {
    this.progress = reduceProgress(this.progress, event)
  }

  private recomposeGraph(): void {
    this.glimpseBatch.cancel() // this composition carries any glimpses waiting for the batch
    const { data, overlay } = composeForest(this.thesaurusGraph, this.forestGraph, { marks: this.forestMarks, pool: this.forestPool })
    this.graphData = data
    this.forestOverlay = overlay
  }

  /** The forest node that carries the selection ring on the graph. */
  private get forestSelectedId(): string | null {
    const s = this.forestState.selection
    if (!s) return null
    return s.kind === 'node' ? s.id : s.kind === 'path' ? s.endpointId : s.target
  }

  private handleForestEvent(e: CustomEvent<AppForestEvent>): void {
    if (FOREST_MOVES.has(e.detail.type)) this.stopReplay(`forest ${e.detail.type}`)
    this.dispatchForest(e.detail)
  }

  private handleForestTarget(type: 'hover' | 'select', e: CustomEvent<{ target: ForestTarget | null }>): void {
    this.dispatchForest({ type, target: e.detail.target })
  }

  private handleForestLookup(e: CustomEvent<{ word: string }>): void {
    this.stopReplay('a forest word lookup')
    this.doLookup(e.detail.word, { soft: true })
  }

  private handleCopy(e: CustomEvent<{ word: string }>) {
    const toast = this.shadowRoot?.querySelector('mf-toast') as MfToast | null
    toast?.show(getString('toast-copied', { word: e.detail.word }))
  }

  /** `soft` (lookups started from the forest): the search box changes only on
   *  success, and a 404 leaves the page as it was with a toast, because forest
   *  words are often phrases the thesaurus does not have.
   *  `history`: 'push' gives the new view its own entry, so Back returns to the
   *  one it replaces; 'replace' takes over an entry the browser already made.
   *  Resolves true when the new view is on screen. */
  private async doLookup(
    word: string,
    { soft = false, history: entry = 'push' }: { soft?: boolean; history?: 'push' | 'replace' } = {},
  ): Promise<boolean> {
    const id = ++this.lookupId
    if (!soft) this.currentWord = word
    this.appState = 'loading'
    this.errorMessage = ''
    this.reportProgress({ type: 'lookup-started', word })
    const stopTimer = startTimer('lookup')

    try {
      const result = await lookupWord(word)
      stopTimer({ word, stale: id !== this.lookupId })
      if (id !== this.lookupId) return false // stale — a newer lookup superseded this one
      this.saveView()
      this.undoToast?.hide() // its offer was about the view being replaced
      this.currentWord = word
      this.result = result
      const graph = transformLookupToGraph(result)
      const nodeIds = new Set(graph.nodes.map(n => n.id))
      const crossLinks = computeCrossLinks(result, nodeIds)
      ++this.graphGen // invalidate any in-flight expansion
      this.thesaurusGraph = { nodes: graph.nodes, links: [...graph.links, ...crossLinks] }
      this.expanded = new Map([[result.word, result]])
      this.unmerged = new Set()
      this.expanding = new Set()
      this.glimpsed = new Map()
      this.fillTargets = queueChildren(new Map(), graph.nodes.filter(n => n.relationType !== 'central').map(n => n.id), result.word)
      this.thirdLevelAdded = new Map()
      this.filling = new Set()
      this.fillFailed = new Set()
      this.lastClickedId = null
      this.dispatchForest({ type: 'word-committed', word: result.word })
      this.reportProgress({
        type: 'lookup-done', word: result.word, senses: result.senses.length,
        words: graph.nodes.length - 1, keepForest: inFlight(this.forestState),
      })
      this.recomposeGraph()
      this.appState = 'ready'
      this.enterView(word, entry)
      this.pumpGlimpses()
      void this.focusSource() // a Re-Centre may have aimed the camera elsewhere
      return true
    } catch (err) {
      stopTimer({ word, failed: true })
      if (id !== this.lookupId) return false // stale
      this.reportProgress({ type: 'lookup-failed', word })
      if (soft && this.result && err instanceof ApiError && err.status === 404) {
        console.info('[forest] forest word not in the thesaurus', { word })
        this.appState = 'ready'
        const toast = this.shadowRoot?.querySelector('mf-toast') as MfToast | null
        toast?.show(getString('forest-lookup-missing', { word }), 5000)
        return false
      }
      this.appState = 'error'
      if (err instanceof ApiError && err.status === 404) {
        this.errorMessage = getString('results-word-not-found', { word })
      } else {
        this.errorMessage = getString('error-generic')
      }
      return false
    }
  }

  private progressPanel(): MfProgressPanel | null {
    return this.shadowRoot?.querySelector('mf-progress-panel') ?? null
  }

  // Stable, so the overlay does not re-render for a new function each update.
  private readonly activityRect = (): DOMRect | null => this.progressPanel()?.toggleRect() ?? null

  private renderBrowseMode() {
    // Nearby (second- and third-order) words still loading: the graph takes no
    // input and the lookup overlay says what is coming.
    const locked = nearbyProgress(this.progress) !== null
    return html`
      <div role="status" aria-live="polite" aria-atomic="true">
        ${this.appState === 'loading'
          ? html`
              <div class="status-message">
                <div class="loading-ring"></div>
                ${getString('status-loading')}
              </div>
            `
          : ''}

        ${this.appState === 'error'
          ? html`<div class="status-message error-message">${this.errorMessage}</div>`
          : ''}

        ${this.appState === 'idle'
          ? html`<div class="status-message">
              ${getString('status-idle')}
              ${this.wordOfTheDay && !this.typed
                ? html`<mf-word-offer .word=${this.wordOfTheDay}></mf-word-offer>`
                : nothing}
            </div>`
          : ''}
      </div>

      ${this.appState === 'ready'
        ? html`
            <div class="rarity-filters" role="group" aria-label="${getString('filter-aria-label')}">
              <label class="rarity-toggle common">
                <input type="checkbox" .checked=${this.showCommon}
                  @change=${(e: Event) => { this.showCommon = (e.target as HTMLInputElement).checked }}>
                ${getString('filter-common')}
              </label>
              <label class="rarity-toggle unusual">
                <input type="checkbox" .checked=${this.showUnusual}
                  @change=${(e: Event) => { this.showUnusual = (e.target as HTMLInputElement).checked }}>
                ${getString('filter-unusual')}
              </label>
              <label class="rarity-toggle rare">
                <input type="checkbox" .checked=${this.showRare}
                  @change=${(e: Event) => { this.showRare = (e.target as HTMLInputElement).checked }}>
                ${getString('filter-rare')}
              </label>
            </div>
          `
        : ''}

      ${this.renderGraph(locked)}

      <mf-results-panel
        .result=${this.result}
        .hiddenRelations=${this.hiddenRelations}
        @mf-relations-change=${this.handleRelationsChange}
        @mf-word-navigate=${this.handleWordNavigate}
        @mf-word-copy=${this.handleCopy}
      ></mf-results-panel>

      ${this.result
        ? html`<mf-forest-panel
            class=${this.progressOpen ? 'progress-open' : ''}
            .state=${this.forestState}
            .lit=${this.forestLit}
            @mf-forest-event=${this.handleForestEvent}
            @mf-forest-lookup=${this.handleForestLookup}
            @mf-forest-sheet-settle=${this.syncForestSheetHeight}
          ></mf-forest-panel>`
        : ''}

      <mf-lookup-overlay
        .state=${this.progress}
        .active=${locked}
        .dockTarget=${this.activityRect}
        @mf-lookup-docked=${() => this.progressPanel()?.beckon()}
      ></mf-lookup-overlay>

      <mf-progress-panel
        .state=${this.progress}
        @mf-progress-toggle=${(e: CustomEvent<{ open: boolean }>) => { this.progressOpen = e.detail.open }}
      ></mf-progress-panel>

      ${this.phone ? this.renderSourceLink(false) : nothing}
    `
  }

  private get phone(): boolean {
    return this.viewportWidth <= PHONE_MAX_WIDTH
  }

  /** The bar across the top: the link to the front page, the search with its
   *  link control, and on a wide screen the source link. */
  private renderHeader() {
    const linkable = this.linkState() !== null
    return html`
      <mf-nav-header
        .name=${getString('nav-home')}
        .label=${getString('nav-home-label')}
        .current=${this.appState === 'idle'}
        @mf-home=${this.handleHome}
      >
        <div class="search-container ${linkable ? 'has-link' : ''}">
          <mf-search-bar
            .placeholder=${getString('search-placeholder')}
            .searchLabel=${getString('search-aria-label')}
            .value=${this.currentWord}
            .reach=${this.reach}
            @mf-search=${this.handleSearch}
            @input=${this.handleTyping}
          ></mf-search-bar>
          ${linkable ? this.renderLinkButton() : nothing}
        </div>
        ${this.phone ? nothing : this.renderSourceLink(true)}
      </mf-nav-header>
    `
  }

  /** GitHub's mark: at the end of the header, or on a phone at the foot of the page. */
  private renderSourceLink(inHeader: boolean) {
    return html`
      <a class="source-link ${inHeader ? '' : 'floating'}" slot=${inHeader ? 'end' : nothing}
        href=${SOURCE_URL} target="_blank" rel="noopener noreferrer"
        aria-label="${getString('source-link')} ${getString('source-link-new-tab')}"
        title=${getString('source-link')}
        ><svg aria-hidden="true" viewBox="0 0 16 16" width="24" height="24"><path d=${GITHUB_MARK} /></svg></a>
    `
  }

  /** Copy link, or Share link where a touch phone can share: the name says what a press does. */
  private renderLinkButton() {
    const share = this.shareSheet()
    const label = share ? getString('link-share') : getString('link-copy')
    return html`
      <button class="link-button" type="button" title=${label}
        aria-disabled=${this.linkBusy ? 'true' : 'false'}
        @click=${this.handleLinkButton}
      ><svg class="icon" aria-hidden="true" viewBox="0 0 24 24">${share ? SHARE_ICON : LINK_ICON}</svg><span class="link-label">${label}</span></button>
    `
  }

  private renderGraph(locked: boolean) {
    return html`
      <mf-force-graph
        .graphData=${this.graphData}
        .hiddenRarities=${this.hiddenRarities}
        .hiddenRelations=${this.hiddenRelations}
        .forest=${this.forestOverlay}
        .forestVisible=${this.forestState.onGraph}
        .forestLit=${this.forestLit}
        .forestSelectedId=${this.forestSelectedId}
        .loading=${isBusy(this.progress)}
        .holdOnArrival=${this.holdGraph}
        .loadingIds=${this.loadingIds}
        .cover=${this.graphCover}
        .homeCandidateId=${this.appState === 'ready' ? this.lastClickedId : null}
        .pickerReach=${locked ? null : this.reach}
        ?inert=${locked}
        @mf-node-select=${this.handleNodeSelect}
        @mf-node-navigate=${this.handleNodeNavigate}
        @mf-node-home=${this.handleNodeHome}
        @mf-node-copy=${this.handleCopy}
        @mf-forest-hover=${(e: CustomEvent<{ target: ForestTarget | null }>) => this.handleForestTarget('hover', e)}
        @mf-forest-select=${(e: CustomEvent<{ target: ForestTarget | null }>) => this.handleForestTarget('select', e)}
        @mf-graph-error=${this.handleGraphError}
      ></mf-force-graph>
    `
  }

  /** The graph could not start (its module or physics did not load).
   *  Nothing in the page can bring it back, so the banner says to reload. */
  private handleGraphError = (e: CustomEvent<{ error: unknown }>): void => this.graphFailed(e.detail?.error)

  private graphFailed(error: unknown): void {
    console.error('[mf-app] the graph could not load', error)
    this.graphError = getString('graph-load-failed')
  }

  render() {
    return html`
      ${this.renderHeader()}

      ${this.graphError || this.errorMessage
        ? html`<div class="banner-container"><mf-error-banner .message=${this.graphError || this.errorMessage}></mf-error-banner></div>`
        : ''}

      ${this.renderBrowseMode()}

      <mf-toast></mf-toast>
      <mf-undo-toast .actionLabel=${getString('undo-action')} @mf-undo=${this.handleUndo}></mf-undo-toast>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'mf-app': MfApp
  }
}
