import { LitElement, html, css, type PropertyValues } from 'lit'
import { customElement, state } from 'lit/decorators.js'
import { lookupWord, ApiError, fetchSavedForests, streamForest, ForestError } from '@/api/client'
import { transformLookupToGraph, mergeExpansion, recentreGraph, mergeGlimpse, addedNodes, solidify, relationReach, resolveEndpoint } from '@/graph/transform'
import {
  composeForest, fadeMarks, forestToGraph, litPaths, nextFadeEnd, streamMarks, FOREST_FADE_MS,
  type ForestGraph, type ForestNodePool, type ForestOverlay, type ForestTarget, type StreamMarks,
} from '@/graph/forest'
import { initialForestState, inFlight, reduceForest, litTarget, sameTarget, type ForestEvent, type ForestState, type StreamPath } from '@/forest/state'
import { initialProgress, isBusy, nearbyProgress, reduceProgress, type ProgressEvent, type ProgressState } from '@/progress/model'
import { holdGraphEnabled, reachSetting, storeReach, type Reach } from '@/lib/settings'
import { startTimer } from '@/lib/timing'
import { rememberedOpen, type MfProgressPanel } from './mf-progress-panel'
import { computeCrossLinks } from '@/graph/cross-links'
import { arrivalBatch, ARRIVAL_WINDOW_MS } from '@/graph/batch'
import { initStrings, getString } from '@/lib/strings'
import type { LookupResult } from '@/types/api'
import type { GraphData, GraphNode, Rarity, RelationType } from '@/graph/types'
import type { MfToast } from './mf-toast'
import type { MfUndoToast } from './mf-undo-toast'
import type { MfForceGraph } from './mf-force-graph'

// Import components so they register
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
}

/** A word owed a glimpse: how many lookups from the word the user searched or
 *  clicked it is (level 1 is that word's own synonyms), and which word that was. */
interface FillEntry { level: number; origin: string }
type FillTargets = ReadonlyMap<string, FillEntry>

// Views kept for Back/Forward; older entries fall back to a fresh lookup.
const MAX_VIEWS = 50
const UNDO_TOAST_MS = 6000
// Second-level glimpses are one lookup each; a few at a time keeps the API and
// the layout calm while they stream in.
const MAX_GLIMPSE_LOOKUPS = 4
// Tuning constant, to be tuned after staging is timed: the most words the
// level-2 glimpses of one search or click may add before its other level-2
// words stop being looked up.
const THIRD_LEVEL_CAP = 150
// The phone layout (forest bottom sheet) applies at this width and below.
const PHONE_MAX_WIDTH = 768
const SOURCE_URL = 'https://github.com/snailuj/metaforge'
// GitHub's own mark (Primer Octicons mark-github, MIT), path unmodified.
const GITHUB_MARK = 'M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z'
// Synonyms always show; these join them only when ticked on the results panel.
const DEFAULT_HIDDEN_RELATIONS: ReadonlySet<RelationType> = new Set(['hyponym', 'hypernym', 'similar'])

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

@customElement('mf-app')
export class MfApp extends LitElement {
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
    }

    .search-container {
      position: absolute;
      top: var(--space-md, 1rem);
      left: 50%;
      transform: translateX(-50%);
      width: min(480px, calc(100% - 2rem));
      z-index: 30;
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

    /* Bottom left, under the results panel (z 10) so it never covers a control.
       On a phone it rides above the forest sheet (--forest-sheet-height). */
    /* GitHub's mark as a link to the repository, which its brand rules allow.
       Those rules forbid recolouring or reshaping it: white on the dark UI,
       no words joined to it. Top left on desktop; on phones it rides above the
       forest sheet, bottom left, clear of the search bar. */
    .source-link {
      position: absolute;
      inset-inline-start: var(--space-md, 1rem);
      inset-block-start: var(--space-md, 1rem);
      z-index: 5;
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

    @media (max-width: 768px) {
      .source-link {
        inset-block-start: auto;
        inset-inline-start: var(--space-sm, 0.5rem);
        inset-block-end: calc(var(--forest-sheet-height, 0px) + env(safe-area-inset-bottom, 0px));
      }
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
      top: calc(var(--space-md, 1rem) + 48px);
      left: 50%;
      transform: translateX(-50%);
      display: flex;
      gap: var(--space-sm, 0.5rem);
      z-index: 15;
    }

    /* The Undo toast sits in the slot under the filters. */
    :host {
      --recentre-slot-top: calc(var(--space-md, 1rem) + 84px);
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
      top: 0;
      left: 0;
      width: 100%;
      z-index: 40;
    }
  `

  @state() private appState: AppState = 'idle'
  @state() private result: LookupResult | null = null
  @state() private graphData: GraphData = { nodes: [], links: [] }
  @state() private errorMessage = ''
  // Set when the graph cannot start. Kept apart from errorMessage, which each lookup clears: no lookup brings the graph back.
  @state() private graphError = ''
  @state() private showCommon = true
  @state() private showUnusual = true
  @state() private showRare = true
  @state() private viewportWidth = window.innerWidth
  // Metaphor forest. forestState is the whole UI state machine (forest/state.ts);
  // the rest is derived from it or is an effect handle.
  @state() private forestState: ForestState = initialForestState()
  @state() private forestOverlay: ForestOverlay | null = null
  @state() private forestLit: ReadonlySet<string> | null = null
  private forestGraph: ForestGraph | null = null
  private forestAbort: AbortController | null = null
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
  private observedSheet: Element | null = null
  private handleResize = () => { this.viewportWidth = window.innerWidth }

  protected updated(changed: PropertyValues): void {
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
    const phone = this.viewportWidth <= PHONE_MAX_WIDTH
    const height = sheet && phone ? Math.round(sheet.getBoundingClientRect().height) : 0
    this.style.setProperty('--forest-sheet-height', `${height}px`)
    // On a phone the search bar and filters cover the graph's top and the sheet its bottom: the graph frames clear of both.
    const bar = this.shadowRoot?.querySelector('.rarity-filters') ?? this.shadowRoot?.querySelector('.search-container')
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
    this.addEventListener('mf-reach-change', this.onReachChange) // a reach picker anywhere inside bubbles it here
    void graphLoaded.then(load => { if (!load.ok) this.graphFailed(load.error) })
    await initStrings()
    this.requestUpdate() // re-render now that strings are loaded

    // Check URL hash for initial word
    const hashWord = this.getWordFromHash()
    if (hashWord) {
      this.doLookup(hashWord, { history: 'replace' })
    }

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
    window.removeEventListener('popstate', this.handlePopState)
    window.removeEventListener('hashchange', this.handleHashChange)
    window.removeEventListener('resize', this.handleResize)
    if (this.forestFadeTimer) clearTimeout(this.forestFadeTimer)
    this.forestFadeTimer = null
    this.glimpseBatch.cancel()
  }

  // The browser already made the entry (a typed URL, or Back to an entry the
  // app holds no view for), so the lookup takes it over rather than pushing.
  private handleHashChange = () => {
    const word = this.getWordFromHash()
    if (word && word !== this.currentWord) {
      this.doLookup(word, { history: 'replace' })
    }
  }

  /** Back/Forward onto an entry whose view is still in memory: put it back as
   *  it was left. Anything else falls through to the hashchange lookup. */
  private handlePopState = () => {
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
    const url = `#/word/${encodeURIComponent(word)}`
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
   *  camera, search box and results move to it, and Back undoes it. */
  private async recentre(): Promise<void> {
    const node = this.thesaurusGraph.nodes.find(n => n.id === this.lastClickedId)
    if (!node || node.relationType === 'central') return
    const gen = this.graphGen
    let result = this.expanded.get(node.id)
    // A word not opened yet is looked up first: it shows the loading ring meanwhile.
    this.markLoading(node.id, !result)
    try {
      result ??= await lookupWord(node.word)
    } catch (err) {
      this.markLoading(node.id, false)
      console.warn('[mf-app] re-centre lookup failed', { nodeId: node.id, word: node.word }, err)
      const toast = this.shadowRoot?.querySelector('mf-toast') as MfToast | null
      toast?.show(getString('recentre-failed', { word: node.word }), 4000)
      return
    }
    this.markLoading(node.id, false)
    if (gen !== this.graphGen) return // the graph was replaced meanwhile

    this.saveView()
    this.thesaurusGraph = recentreGraph(this.thesaurusGraph, node.id)
    this.expanded = new Map(this.expanded).set(node.id, result)
    this.currentWord = node.word
    this.result = result
    this.lastClickedId = null
    this.recomposeGraph()
    this.enterView(node.word, 'push')
    console.info('[mf-app] re-centred', { word: node.word, nodes: this.thesaurusGraph.nodes.length })
    this.undoToast?.show(getString('undo-recentred', { word: node.word }), UNDO_TOAST_MS)
    await this.focusSource()
  }

  private handleUndo(): void {
    history.back()
  }

  private getWordFromHash(): string | null {
    const match = window.location.hash.match(/^#\/word\/(.+)$/)
    return match ? decodeURIComponent(match[1]) : null
  }

  private async handleSearch(e: CustomEvent<{ word: string }>) {
    this.doLookup(e.detail.word)
  }

  /** Double-click: start afresh at the node's word, with Undo on offer. */
  private async handleNodeNavigate(e: CustomEvent<{ id?: string; word: string }>) {
    const node = e.detail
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
    if (e.detail?.id) this.lastClickedId = e.detail.id
    void this.recentre()
  }

  /** Single click: open the node's own relations onto the graph, keeping the
   *  source and every earlier expansion where they are. */
  private async handleNodeSelect(e: CustomEvent<GraphNode>) {
    const node = e.detail
    this.lastClickedId = node.relationType === 'central' ? null : node.id
    if (node.relationType === 'central') return
    this.undoToast?.hide() // its offer was about the last home; this click offers a new one
    if (this.expanded.has(node.id) || this.expanding.has(node.id)) {
      console.debug('[mf-app] node already expanded', { nodeId: node.id })
      return
    }

    const gen = this.graphGen
    this.expanding.add(node.id)
    this.markLoading(node.id, true)
    this.reportProgress({ type: 'expansion-started', word: node.word })
    try {
      const result = this.glimpsed.get(node.id) ?? await lookupWord(node.word)
      if (gen !== this.graphGen) return // stale — the graph was replaced meanwhile
      // Words on the graph in full before this click; anything else the click leads to is new to the eye.
      const before = new Set(this.thesaurusGraph.nodes.filter(n => !n.ghost).map(n => n.id))
      const merged = mergeExpansion(this.thesaurusGraph, node.id, result)
      // Everything the node now leads to is a word this click added: it turns
      // solid, and each is owed its own glimpse.
      const children = merged.links.filter(l => resolveEndpoint(l.source) === node.id).map(l => resolveEndpoint(l.target))
      this.thesaurusGraph = solidify(merged, [node.id, ...children])
      this.expanded = new Map(this.expanded).set(node.id, result)
      this.fillTargets = queueChildren(this.fillTargets, children, node.id)
      console.debug('[mf-app] expanded node', { nodeId: node.id, nodes: this.thesaurusGraph.nodes.length })
      this.reportProgress({ type: 'expansion-done', word: node.word, words: children.length })
      this.recomposeGraph()
      this.pumpGlimpses()
      void this.frameNewWords(node.id, children.filter(id => !before.has(id)))
    } catch (err) {
      console.warn('[mf-app] second-order expansion failed', { nodeId: node.id, word: node.word }, err)
      if (gen === this.graphGen) this.reportProgress({ type: 'expansion-failed', word: node.word })
    } finally {
      this.expanding.delete(node.id)
      this.markLoading(node.id, false)
    }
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

  /** Start glimpses for owed words the graph shows, up to the lookup limit, and
   *  tell the activity log how many more are waiting for a slot. */
  private pumpGlimpses(): void {
    if (this.fillTargets.size === 0) {
      this.reportProgress({ type: 'glimpses-waiting', n: 0 })
      return
    }
    const reach = relationReach(this.thesaurusGraph, this.hiddenRelations)
    const byId = new Map(this.thesaurusGraph.nodes.map(n => [n.id, n]))
    let waiting = 0
    for (const [id, entry] of this.fillTargets) {
      if (entry.level >= this.reach || this.thirdLevelFull(entry)) continue // kept for if the reach is raised
      if (this.glimpsed.has(id) || this.expanded.has(id) || this.filling.has(id) || this.fillFailed.has(id)) continue
      if (reach && !reach.has(id)) continue // hidden: glimpsed if a toggle reveals it
      const node = byId.get(id)
      if (!node || this.hiddenRarities.has(node.rarity ?? 'unusual')) continue
      if (this.filling.size < MAX_GLIMPSE_LOOKUPS) void this.glimpse(node, entry)
      else waiting++
    }
    this.reportProgress({ type: 'glimpses-waiting', n: waiting })
  }

  /** Has this entry's search or click already filled its share of third-level words? */
  private thirdLevelFull(entry: FillEntry): boolean {
    return entry.level === 2 && (this.thirdLevelAdded.get(entry.origin) ?? 0) >= this.thirdLevelCap
  }

  private async glimpse(node: GraphNode, entry: FillEntry): Promise<void> {
    const gen = this.graphGen
    let merged = false
    this.filling.add(node.id)
    this.reportProgress({ type: 'glimpse-started' })
    const stopTimer = startTimer('glimpse')
    try {
      const result = await lookupWord(node.word)
      stopTimer({ word: node.word, stale: gen !== this.graphGen })
      if (gen !== this.graphGen) return // stale — the graph was replaced meanwhile
      // A click may have expanded it meanwhile; its lookup is still worth keeping.
      const before = this.thesaurusGraph
      if (!this.expanded.has(node.id)) this.thesaurusGraph = mergeGlimpse(before, node.id, result)
      const added = addedNodes(before, this.thesaurusGraph)
      this.glimpsed = new Map(this.glimpsed).set(node.id, result)
      this.fillTargets = queueGlimpsed(this.fillTargets, node.id, entry, added)
      if (entry.level === 2) {
        this.thirdLevelAdded = new Map(this.thirdLevelAdded).set(entry.origin, (this.thirdLevelAdded.get(entry.origin) ?? 0) + added.length)
      }
      merged = true
      this.reportProgress({ type: 'glimpse-done' })
    } catch (err) {
      console.warn('[mf-app] glimpse failed', { nodeId: node.id, word: node.word }, err)
      if (gen === this.graphGen) {
        this.fillFailed.add(node.id)
        this.reportProgress({ type: 'glimpse-failed' })
      }
    } finally {
      if (gen === this.graphGen) {
        this.filling.delete(node.id)
        this.pumpGlimpses()
        if (merged) this.glimpseBatch.arrive(this.filling.size > 0)
      }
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
    this.doLookup(e.detail.word)
  }

  // --- Metaphor forest ---

  /** Feed one event to the forest state machine, then run what the change
   *  implies: abort a superseded request, start a new one, recompose the graph
   *  when the forest changes, and recompute the lit paths. */
  private dispatchForest(event: ForestEvent): void {
    const prev = this.forestState
    const next = reduceForest(prev, event)
    if (next === prev) return
    this.forestState = next

    // Any seq move ends the request in flight: Cancel, or a new word.
    if (next.seq !== prev.seq && inFlight(prev)) this.reportProgress({ type: 'forest-ended', outcome: 'cancelled' })
    if (next.seq !== prev.seq && this.forestAbort) {
      console.debug('[forest] aborting superseded request', { word: prev.word, seq: prev.seq })
      this.forestAbort.abort()
      this.forestAbort = null
    }
    if (next.request.kind === 'loading' && next.seq !== prev.seq) void this.runForest(next)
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
        this.dispatchForest({ type: 'failed', seq, error: err.kind, retryAfterSeconds: err.retryAfterSeconds })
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

  private handleForestEvent(e: CustomEvent<ForestEvent>): void {
    this.dispatchForest(e.detail)
  }

  private handleForestTarget(type: 'hover' | 'select', e: CustomEvent<{ target: ForestTarget | null }>): void {
    this.dispatchForest({ type, target: e.detail.target })
  }

  private handleForestLookup(e: CustomEvent<{ word: string }>): void {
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
      <div class="search-container">
        <mf-search-bar
          .placeholder=${getString('search-placeholder')}
          .searchLabel=${getString('search-aria-label')}
          .value=${this.currentWord}
          .reach=${this.reach}
          @mf-search=${this.handleSearch}
        ></mf-search-bar>
      </div>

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
          ? html`<div class="status-message">${getString('status-idle')}</div>`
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

      <a class="source-link" href=${SOURCE_URL} target="_blank" rel="noopener noreferrer"
        aria-label="${getString('source-link')} ${getString('source-link-new-tab')}"
        title=${getString('source-link')}
        ><svg aria-hidden="true" viewBox="0 0 16 16" width="24" height="24"><path d=${GITHUB_MARK} /></svg></a>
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
