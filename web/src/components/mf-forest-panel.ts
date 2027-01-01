import { LitElement, html, css, nothing, type PropertyValues } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { getString } from '@/lib/strings'
import { StringsController } from '@/lib/strings-controller'
import type { ForestEndpoint, ForestResponse } from '@/types/api'
import type { ForestSuggestion } from '@/api/client'
import { LIVE_SCORE, pathKey, pathTarget, type ForestTarget } from '@/graph/forest'
import { DEFAULT_HIDDEN_RELATIONS, buildLink } from '@/graph/deep-link'
import { MAX_HOPS, MIN_HOPS, canBrowse, forgeBlocked, inFlight, initialForestState, readingStored, sameTarget, storedOffer, type AppForestEvent, type ForestState } from '@/forest/state'
import { displayLine } from '@/forest/line'
import { clampSheetHeight, releaseVelocity, snapSheet, type DragSample, type SheetHeights, type SheetState } from '@/forest/sheet'

const HOP_OPTIONS = Array.from({ length: MAX_HOPS - MIN_HOPS + 1 }, (_, i) => MIN_HOPS + i)

// What a minimised sheet hides: focus on any of it moves to the handle.
const HIDDEN_WHEN_MINIMISED = '.controls *, .saved *, .on-graph, .on-graph *, .sheet-toggle, .body *'

// The phone layout's breakpoint, as in the styles below.
const PHONE_QUERY = '(max-width: 768px)'
// A press that moves less than this is a tap, so the handle's click still works.
const TAP_SLOP_PX = 6
// Enough recent pointer samples to cover releaseVelocity's window at 120 Hz.
const MAX_DRAG_SAMPLES = 32
// The released sheet's slide to its height; the transition in the styles matches.
const SLIDE_MS = 200

/** The address that opens a suggested word with its stored forest. Following it
 *  reads that forest by id and never starts a new one (mf-app, openLink). */
function suggestionHref({ word, forestId }: ForestSuggestion): string {
  return buildLink({ home: word, from: word, open: [], hiddenRelations: DEFAULT_HIDDEN_RELATIONS, hiddenRarities: new Set(), forestId }).hash
}

/** Whether `control`, which has focus, is about to go as the request moves on. */
function controlGoes(control: Element, prev: ForestState, next: ForestState): boolean {
  if (control.matches('[data-testid="forest-cancel"]')) return inFlight(prev) && !inFlight(next)
  return control.matches('.alert *') && forgeBlocked(prev) && !forgeBlocked(next)
}

interface SheetDrag {
  pointerId: number
  startY: number
  from: SheetState
  samples: DragSample[]
  heights: SheetHeights | null  // measured once the press becomes a drag
}

/**
 * The metaphor forest panel: the accessible surface for the forest. Every graph
 * gesture has an equivalent here (hover or focus an item to light its path,
 * Highlight path to keep it lit, Look up to navigate), and it works with no
 * graph at all. Presentational: it renders a ForestState and emits the
 * reducer's UI events as `mf-forest-event`; mf-app owns the state.
 */
@customElement('mf-forest-panel')
export class MfForestPanel extends LitElement {
  // Renders before the strings file loads; re-render when it does.
  protected readonly strings = new StringsController(this)

  static styles = css`
    :host {
      position: absolute;
      top: calc(var(--header-block-size, 3.5rem) + var(--space-md, 1rem));
      inset-inline-end: var(--space-md, 1rem);
      width: min(23rem, calc(100% - 2 * var(--space-md, 1rem)));
      /* --progress-reserve: room mf-app keeps clear for the activity panel below. */
      max-height: calc(100% - var(--header-block-size, 3.5rem) - 3 * var(--space-md, 1rem) - var(--progress-reserve, 0px));
      z-index: 25;
      display: flex;
      background: var(--colour-panel-deep);
      border: 1px solid var(--colour-forest-branch-faint);
      border-block-start: 2px solid var(--colour-forest-branch-dim);
      border-radius: var(--hud-radius, 4px);
      backdrop-filter: blur(10px);
      color: var(--colour-text-primary);
      font-family: var(--font-body);
      font-size: 0.9rem;
      line-height: 1.45;
    }

    section {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }

    /* The message and words over a shown forest can outgrow a short window or
       200% zoom: the panel then scrolls as a whole, and the list keeps some height. */
    section[data-refused] { overflow-y: auto; }
    section[data-refused] .head { flex: none; }
    section[data-refused] .body[data-has-list] { min-height: 9rem; }
    :host([dragging]) section { overflow: hidden; }

    .head {
      padding: var(--space-md, 1rem) var(--space-md, 1rem) 0;
    }

    .title-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-sm, 0.5rem);
    }

    h2 {
      margin: 0;
      font-family: var(--font-heading);
      font-size: 1.25rem;
      font-weight: 400;
      color: var(--colour-accent-gold);
    }

    h2:focus { outline: none; }
    h2:focus-visible { outline: 2px solid var(--colour-forest-branch); outline-offset: 2px; }

    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: var(--space-sm, 0.5rem);
      margin-block-start: var(--space-sm, 0.5rem);
    }

    .steps {
      display: flex;
      flex-direction: column;
      gap: var(--space-xs, 0.25rem);
    }

    .steps label, .on-graph {
      font-size: 0.8rem;
      color: var(--colour-text-secondary);
    }

    select, button {
      font: inherit;
      min-height: 2.75rem;
      border-radius: var(--hud-radius, 4px);
      cursor: pointer;
    }

    select {
      min-width: 6.5rem;
      padding-inline: var(--space-sm, 0.5rem);
      background: var(--colour-bg-secondary);
      color: var(--colour-text-primary);
      border: 1px solid var(--colour-forest-branch-dim);
    }

    .primary {
      min-width: 7.5rem;
      padding-inline: var(--space-lg, 1.5rem);
      background: var(--colour-accent-gold);
      color: var(--colour-bg-primary);
      border: 1px solid var(--colour-accent-gold);
      font-family: var(--font-heading);
      font-size: 1.05rem;
      letter-spacing: 0.02em;
    }

    .primary[aria-disabled='true'] {
      cursor: progress;
      background: transparent;
      color: var(--colour-accent-gold);
    }

    /* No new forest can be made: the message below says why. */
    .primary.blocked {
      cursor: not-allowed;
      color: var(--colour-text-secondary);
      border-color: var(--colour-forest-branch-dim);
    }

    .secondary {
      padding-inline: var(--space-md, 1rem);
      background: transparent;
      color: var(--colour-text-primary);
      border: 1px solid var(--colour-forest-branch-dim);
    }

    .secondary:hover, select:hover { border-color: var(--colour-forest-branch); }

    .saved {
      display: flex;
      align-items: center;
      gap: var(--space-sm, 0.5rem);
      margin-block-start: var(--space-sm, 0.5rem);
      font-size: 0.8rem;
      color: var(--colour-text-secondary);
    }

    .saved button {
      min-width: 2.75rem;
      background: transparent;
      color: var(--colour-text-primary);
      border: 1px solid var(--colour-forest-branch-dim);
      font-size: 1.1rem;
    }

    .saved button:hover { border-color: var(--colour-forest-branch); }
    .saved button[aria-disabled='true'] { cursor: progress; color: var(--colour-text-secondary); }

    .on-graph {
      display: inline-flex;
      align-items: center;
      gap: var(--space-sm, 0.5rem);
      min-height: 2.75rem;
      cursor: pointer;
    }

    .on-graph input {
      inline-size: 1.1rem;
      block-size: 1.1rem;
      accent-color: var(--colour-forest-branch);
      margin: 0;
    }

    :focus-visible {
      outline: 2px solid var(--colour-forest-branch);
      outline-offset: 2px;
    }

    .status, .alert {
      margin-block-start: var(--space-sm, 0.5rem);
    }

    .status:empty, .alert:empty { display: none; }

    .status {
      display: flex;
      gap: var(--space-sm, 0.5rem);
      align-items: baseline;
      color: var(--colour-text-secondary);
    }

    .alert {
      padding: var(--space-sm, 0.5rem) var(--space-md, 1rem);
      border-inline-start: 2px solid var(--colour-alert-text);
      background: var(--colour-alert-bg);
      color: var(--colour-alert-text);
    }

    /* Nothing broke, so this message is calm rather than red. */
    .alert.calm {
      padding-block: 0.75rem;
      border-inline-start-color: var(--colour-forest-branch);
      background: var(--colour-forest-branch-faint);
      color: var(--colour-text-primary);
    }

    #forest-alert-text { text-wrap: pretty; } /* no lone last word above the links */

    /* Two even columns, so 4 words of any length make a tidy block. */
    .suggestions {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--space-sm, 0.5rem);
      max-inline-size: 24rem;
      list-style: none;
      margin: var(--space-sm, 0.5rem) 0 0;
      padding: 0;
    }

    .suggestions a {
      display: flex;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      min-block-size: 2.75rem;
      block-size: 100%;
      padding: var(--space-xs, 0.25rem) var(--space-sm, 0.5rem);
      border: 1px solid var(--colour-forest-hop);
      border-radius: var(--hud-radius, 4px);
      color: var(--colour-forest-endpoint);
      font-family: var(--font-heading);
      font-size: 1.05rem;
      text-align: center;
      text-decoration: none;
      overflow-wrap: anywhere;
    }

    /* Not on touch: the sheet grows under the finger that pressed Forge, and a
       word there would look chosen. */
    @media (hover: hover) {
      .suggestions a:hover {
        border-color: var(--colour-forest-branch);
        text-decoration: underline;
        text-underline-offset: 0.2em;
      }
    }

    .show-stored { margin-block-start: var(--space-sm, 0.5rem); }

    .ring {
      flex: none;
      inline-size: 0.8rem;
      block-size: 0.8rem;
      border-radius: 50%;
      border: 2px solid var(--colour-forest-branch-dim);
      border-block-start-color: var(--colour-forest-branch);
    }

    @media (prefers-reduced-motion: no-preference) {
      .ring { animation: spin 1s linear infinite; }
      .item { transition: background-color 140ms ease, border-color 140ms ease; }
    }

    @keyframes spin { to { transform: rotate(360deg); } }

    @media (max-width: 768px) and (prefers-reduced-motion: no-preference) {
      :host([sliding]) { transition: height 200ms ease-out; } /* SLIDE_MS */
    }

    .intro {
      margin-block-start: var(--space-sm, 0.5rem);
      color: var(--colour-text-secondary);
    }

    .sheet-toggle, .sheet-handle { display: none; }

    .body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: var(--space-sm, 0.5rem) var(--space-md, 1rem) var(--space-md, 1rem);
      scrollbar-width: thin;
      scrollbar-color: var(--colour-forest-branch-dim) transparent;
    }

    .legend {
      margin: 0 0 var(--space-sm, 0.5rem);
      font-size: 0.8rem;
      color: var(--colour-text-secondary);
    }

    .legend-mark, .live-mark { color: var(--colour-forest-live); }

    .list {
      list-style: none;
      margin: 0;
      padding: 0;
    }

    .item {
      padding: var(--space-sm, 0.5rem) var(--space-sm, 0.5rem) var(--space-sm, 0.5rem) var(--space-md, 1rem);
      border-inline-start: 2px solid transparent;
      border-block-end: 1px solid var(--colour-forest-branch-faint);
    }

    .item:last-child { border-block-end: none; }

    .item[data-lit] {
      border-inline-start-color: var(--colour-forest-branch);
      background: var(--colour-forest-branch-faint);
    }

    .item-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: var(--space-sm, 0.5rem);
    }

    h3 {
      margin: 0;
      font-family: var(--font-heading);
      font-size: 1.05rem;
      font-weight: 400;
      color: var(--colour-forest-endpoint);
    }

    .score {
      flex: none;
      font-size: 0.8rem;
      color: var(--colour-text-secondary);
      font-variant-numeric: tabular-nums;
    }

    .live {
      color: var(--colour-forest-live);
      margin-inline-end: var(--space-xs, 0.25rem);
    }

    .line {
      margin: var(--space-xs, 0.25rem) 0 var(--space-sm, 0.5rem);
      font-size: 1.05rem;
      font-style: italic;
      line-height: 1.4;
    }

    /* The path as a branch: a cyan rail through the words, each ground set
       between the two words it joins. Mirrors the graph. */
    .path {
      list-style: none;
      margin: 0;
      padding: 0;
      font-size: 0.8rem;
    }

    .path > li {
      position: relative;
      padding-inline-start: 1.1rem;
    }

    .path > li::before {
      content: '';
      position: absolute;
      inset-inline-start: 0.2rem;
      inset-block-start: 0.45em;
      inline-size: 0.45rem;
      block-size: 0.45rem;
      border-radius: 50%;
      border: 1px solid var(--colour-forest-hop);
      background: var(--colour-panel-deep);
    }

    .path > li:first-child::before {
      background: var(--colour-accent-gold);
      border-color: var(--colour-accent-gold);
    }

    .path > li:last-child::before {
      background: var(--colour-forest-endpoint);
      border-color: var(--colour-forest-endpoint);
      box-shadow: 0 0 6px var(--colour-forest-branch);
    }

    .path > li:not(:last-child)::after {
      content: '';
      position: absolute;
      inset-inline-start: calc(0.2rem + 0.225rem - 0.5px);
      inset-block: calc(0.45em + 0.5rem) -0.45em;
      inline-size: 1px;
      background: var(--colour-forest-branch-dim);
    }

    .word { color: var(--colour-text-primary); }

    .ground {
      display: block;
      padding-block: 0.1rem 0.2rem;
      font-style: italic;
      color: var(--colour-forest-ground);
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-sm, 0.5rem);
      margin-block-start: var(--space-sm, 0.5rem);
    }

    .actions button {
      padding-inline: var(--space-md, 1rem);
      background: transparent;
      color: var(--colour-text-secondary);
      border: 1px solid var(--colour-forest-branch-faint);
      font-size: 0.8rem;
    }

    .actions button:hover {
      color: var(--colour-text-primary);
      border-color: var(--colour-forest-branch-dim);
    }

    .actions button[aria-pressed='true'] {
      color: var(--colour-bg-primary);
      background: var(--colour-forest-branch);
      border-color: var(--colour-forest-branch);
    }

    .vh {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    /* Phone: a bottom sheet in three heights. Minimised keeps the heading and
       status; Bar adds the controls, so Forge is one tap away; Open adds the list. */
    @media (max-width: 768px) {
      :host {
        position: fixed;
        top: auto;
        inset-inline: 0;
        inset-block-end: 0;
        width: auto;
        max-height: 75dvh;
        border-radius: 10px 10px 0 0;
        border-inline: none;
        border-block-end: none;
        padding-block-end: env(safe-area-inset-bottom, 0);
      }

      .head { padding-block-start: 0.75rem; }

      /* The grip is thin; the button round it is a full touch target. It
         overlaps the title row's middle, which holds nothing to press. */
      .sheet-handle {
        display: flex;
        justify-content: center;
        align-items: flex-start;
        position: absolute;
        inset-block-start: 0;
        inset-inline: 0;
        margin-inline: auto;
        inline-size: 4rem;
        block-size: 2.75rem;
        padding: 0.375rem 0 0;
        background: transparent;
        border: none;
        cursor: grab;
        touch-action: none;
      }

      .sheet-handle:focus-visible { outline-offset: -2px; }

      .grip {
        inline-size: 2.25rem;
        block-size: 0.25rem;
        border-radius: 0.125rem;
        background: var(--colour-forest-branch);
      }

      .title-row {
        touch-action: none;
        user-select: none;
      }

      .sheet-toggle {
        display: inline-block;
        position: relative;
        z-index: 1; /* above the handle, should a long label reach under it */
        padding-inline: var(--space-md, 1rem);
        background: transparent;
        color: var(--colour-forest-branch);
        border: 1px solid var(--colour-forest-branch-dim);
        font-size: 0.8rem;
      }

      /* While dragged the sheet shows everything it could, clipped to the
         height the finger sets (inline, border-box, as measured). */
      :host([dragging]) {
        box-sizing: border-box;
        max-height: none;
        overflow: hidden;
      }

      :host(:not([sheet-open]):not([dragging])) .body[data-has-list] { display: none; }

      /* Minimised: one row of heading and status, or two if the status is long. */
      :host([sheet-minimised]:not([dragging])) .controls,
      :host([sheet-minimised]:not([dragging])) .saved,
      :host([sheet-minimised]:not([dragging])) .on-graph,
      :host([sheet-minimised]:not([dragging])) .sheet-toggle,
      :host([sheet-minimised]:not([dragging])) .body { display: none; }

      :host([sheet-minimised]:not([dragging])) .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        column-gap: var(--space-md, 1rem);
        padding-block-end: var(--space-sm, 0.5rem);
      }

      :host([sheet-minimised]:not([dragging])) .status {
        flex: 1 1 auto;
        margin-block-start: 0;
      }

      :host([sheet-minimised]:not([dragging])) .alert { flex: 1 1 100%; }
    }
  `

  @property({ attribute: false }) state: ForestState = initialForestState()
  @property({ attribute: false }) lit: ReadonlySet<string> | null = null
  // Phone layout only; ignored by the desktop styles. Reflected as the
  // sheet-open (Open) and sheet-minimised attributes.
  @state() private sheet: SheetState = 'bar'
  // The height a minimised sheet goes back to.
  private restoreTo: Exclude<SheetState, 'min'> = 'bar'

  get sheetOpen(): boolean { return this.sheet === 'open' }
  set sheetOpen(open: boolean) {
    if (open) this.sheet = 'open'
    else if (this.sheet === 'open') this.sheet = 'bar'
  }

  private drag: SheetDrag | null = null
  private swallowClick = false

  private focusPrimaryAfterUpdate = false
  private focusHeadingAfterUpdate = false

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has('state')) {
      const prev = changed.get('state') as ForestState | undefined
      this.followForest(prev)
      this.followFocus(prev)
    }
    this.toggleAttribute('sheet-open', this.sheet === 'open')
    this.toggleAttribute('sheet-minimised', this.sheet === 'min')
  }

  /** The sheet's height follows the forest: one you forged opens the list
   *  (unless the sheet is minimised), and losing the list closes it. */
  private followForest(prev: ForestState | undefined): void {
    const response = this.forestResponse(this.state)
    // A stream's later snapshots and its final forest only add to the first,
    // so they never reopen a sheet the user closed.
    const sameStream = prev?.request.kind === 'streaming' && !!prev.request.snapshot && !!this.forestResponse(prev)
    // Only a forge you started is "forged": browsing and a link's forest arrive
    // with nothing in flight, and the sheet keeps whatever the user chose.
    const forged = !!prev && inFlight(prev) && !sameStream && response !== this.forestResponse(prev)
    if (response && forged && this.sheet !== 'min') this.sheet = 'open'
    if (!response) {
      this.sheetOpen = false
      this.restoreTo = 'bar'
    }
  }

  private followFocus(prev: ForestState | undefined): void {
    // The control that had focus is about to disappear.
    const active = this.shadowRoot?.activeElement
    if (prev && prev.word !== this.state.word && active) this.focusHeadingAfterUpdate = true
    else if (prev && active && controlGoes(active, prev, this.state)) this.focusPrimaryAfterUpdate = true
  }

  protected updated(changed: PropertyValues): void {
    if (changed.has('sheet') && this.sheet === 'min' && this.shadowRoot!.activeElement?.matches(HIDDEN_WHEN_MINIMISED)) {
      this.shadowRoot!.querySelector<HTMLElement>('[data-testid="forest-sheet-handle"]')?.focus()
    }
    // Set after render: a select's value only sticks once its options exist.
    const select = this.shadowRoot!.querySelector<HTMLSelectElement>('#forest-steps')
    if (select) select.value = String(this.state.maxHops)
    if (this.focusPrimaryAfterUpdate) this.shadowRoot!.querySelector<HTMLElement>('[data-testid="forest-primary"]')?.focus()
    if (this.focusHeadingAfterUpdate) this.shadowRoot!.querySelector<HTMLElement>('h2')?.focus()
    this.focusPrimaryAfterUpdate = this.focusHeadingAfterUpdate = false
  }

  private forestResponse(s: ForestState): ForestResponse | null {
    return s.content.kind === 'forest' ? s.content.response : null
  }

  private emit(event: AppForestEvent): void {
    this.dispatchEvent(new CustomEvent('mf-forest-event', { detail: event, bubbles: true, composed: true }))
  }

  private onPrimary(): void {
    if (inFlight(this.state) || forgeBlocked(this.state)) return
    this.emit({ type: 'forge' })
  }

  private onCancel(): void {
    this.emit({ type: 'cancel' })
    // The prop update that removes Cancel may land after this handler.
    this.focusPrimaryAfterUpdate = true
  }

  /** Minimise, or go back to the height the sheet had before. */
  private onHandle(): void {
    if (this.swallowClick) return
    if (this.sheet === 'min') {
      this.sheet = this.restoreTo
    } else {
      this.restoreTo = this.sheet
      this.sheet = 'min'
    }
  }

  /** A press on the handle or title row, on a phone, may become a drag. */
  private onDragStart(e: PointerEvent): void {
    const from = e.target as Element
    if (this.drag || !e.isPrimary || e.button !== 0 || !from.closest('.sheet-handle, .title-row')) return
    if (from.closest('.sheet-toggle') || this.hasAttribute('sliding') || !window.matchMedia?.(PHONE_QUERY).matches) return
    this.drag = { pointerId: e.pointerId, startY: e.clientY, from: this.sheet, samples: [{ t: performance.now(), y: e.clientY }], heights: null }
  }

  private onDragMove(e: PointerEvent): void {
    const drag = this.drag
    if (!drag || e.pointerId !== drag.pointerId) return
    if (!drag.heights) {
      if (Math.abs(drag.startY - e.clientY) < TAP_SLOP_PX) return
      // Captured only now: a tap keeps the browser's click on the button pressed.
      try {
        (e.currentTarget as Element).setPointerCapture(e.pointerId)
      } catch (err) {
        console.debug('[forest-panel] no pointer capture for the sheet drag', err)
      }
      drag.heights = this.measureHeights()
      this.setAttribute('dragging', '')
      console.debug('[forest-panel] sheet drag', { from: drag.from, heights: drag.heights })
    }
    drag.samples.push({ t: performance.now(), y: e.clientY })
    if (drag.samples.length > MAX_DRAG_SAMPLES) drag.samples.shift()
    this.style.height = `${this.dragHeight(drag, e.clientY)}px`
  }

  /** Release snaps to a height; a cancelled drag goes back to where it started. */
  private onDragEnd(e: PointerEvent): void {
    const drag = this.drag
    if (!drag || e.pointerId !== drag.pointerId) return
    this.drag = null
    if (!drag.heights) return // a tap: the handle's own click does the rest
    // A mouse drag that ends on the handle also clicks it; that click is no press.
    this.swallowClick = true
    setTimeout(() => { this.swallowClick = false })
    let to = drag.from
    if (e.type === 'pointerup') {
      drag.samples.push({ t: performance.now(), y: e.clientY })
      to = snapSheet(drag.heights, this.dragHeight(drag, e.clientY), releaseVelocity(drag.samples))
    }
    console.debug('[forest-panel] sheet released', { from: drag.from, to, cancelled: e.type !== 'pointerup' })
    this.slideTo(to, drag)
  }

  /** Slide to the height `to` rests at, unless the reader asks for less motion. */
  private slideTo(to: SheetState, drag: SheetDrag): void {
    if (!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
      void this.settleSheet(to, drag.from)
      return
    }
    const heights = drag.heights!
    this.setAttribute('sliding', '')
    this.getBoundingClientRect() // lay out at the release height, so the change animates
    this.style.height = `${heights[to] ?? heights.bar}px`
    setTimeout(() => {
      this.removeAttribute('sliding')
      void this.settleSheet(to, drag.from)
    }, SLIDE_MS)
  }

  private dragHeight(drag: SheetDrag, y: number): number {
    const heights = drag.heights!
    return clampSheetHeight(heights, (heights[drag.from] ?? heights.bar) + drag.startY - y)
  }

  private async settleSheet(to: SheetState, from: SheetState): Promise<void> {
    // The list may have gone while the sheet moved; Open needs one.
    if (to === 'open' && !this.forestResponse(this.state)) to = 'bar'
    if (to === 'min' && from !== 'min') this.restoreTo = from
    this.sheet = to
    await this.updateComplete
    this.style.removeProperty('height')
    this.removeAttribute('dragging')
    this.dispatchEvent(new CustomEvent('mf-forest-sheet-settle', { bubbles: true, composed: true }))
  }

  /** Each height the sheet can rest at now, measured by laying it out in that
   *  state: a few forced layouts, once per drag. Open only with a list. */
  private measureHeights(): SheetHeights {
    const layOut = (state: SheetState) => {
      this.toggleAttribute('sheet-open', state === 'open')
      this.toggleAttribute('sheet-minimised', state === 'min')
      return this.getBoundingClientRect().height
    }
    const heights = { min: layOut('min'), bar: layOut('bar'), open: this.forestResponse(this.state) ? layOut('open') : null }
    layOut(this.sheet)
    return heights
  }

  private onKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return
    if (this.state.selection) {
      this.emit({ type: 'select', target: null })
    } else if (this.sheetOpen) {
      this.sheetOpen = false
      this.updateComplete.then(() => this.shadowRoot!.querySelector<HTMLElement>('[data-testid="forest-sheet-toggle"]')?.focus())
    }
  }

  private pathTarget(e: ForestEndpoint): ForestTarget {
    return pathTarget(e)
  }

  private statusText(): string {
    const { request, content, notice, word } = this.state
    const kept = content.kind === 'forest'
    if (request.kind === 'streaming') return getString('forest-streaming', { n: request.snapshot?.endpoints.length ?? 0 })
    if (request.kind === 'loading') return this.loadingText()
    if (notice === 'found' && kept) {
      const endpoints = content.response.endpoints
      return getString('forest-found', { n: endpoints.length, live: endpoints.filter(e => e.score >= LIVE_SCORE).length, word })
    }
    if (notice === 'browsed' && kept && this.state.savedIndex !== null) {
      const endpoints = content.response.endpoints
      return getString('forest-browsed', {
        index: this.state.savedIndex + 1, total: this.state.saved.length,
        n: endpoints.length, live: endpoints.filter(e => e.score >= LIVE_SCORE).length,
      })
    }
    if (notice === 'empty-kept') return getString('forest-empty-kept')
    if (notice === 'cancelled') return kept ? getString('forest-cancelled-kept') : getString('forest-cancelled')
    if (content.kind === 'empty') return getString('forest-empty', { word, generated: content.response.stats.generated })
    return ''
  }

  private loadingText(): string {
    const { content, word } = this.state
    if (readingStored(this.state)) return getString('forest-loading-stored')
    return content.kind === 'forest' ? getString('forest-loading-kept', { word }) : getString('forest-loading', { word })
  }

  private alertText(): string {
    const { request, content, word } = this.state
    if (request.kind !== 'failed') return ''
    if (forgeBlocked(this.state)) return this.refusalText()
    const message = request.error === 'busy'
      ? request.retryAfterSeconds
        ? getString('forest-error-busy', { seconds: request.retryAfterSeconds })
        : getString('forest-error-busy-soon')
      : getString(`forest-error-${request.error}`, { word })
    return content.kind === 'forest' ? `${message} ${getString('forest-error-kept')}` : message
  }

  /** Why no new forest can be made, leading into the offer or the words below it. */
  private refusalText(): string {
    const { content, word, maxHops, saved } = this.state
    const stored = storedOffer(this.state)
    const suggestions = this.suggestions().length
    // New forest was pressed: whatever the reason, the answer is that none can be made.
    if (content.kind === 'forest') return getString('forest-error-no-new-forests', { saved: saved.length, suggestions })
    if (stored !== null) return getString('forest-not-stored-steps', { n: maxHops, word, stored })
    return getString('forest-error-not-stored', { word, suggestions })
  }

  /** The words to offer: none while the word itself has a forest to offer. */
  private suggestions(): readonly ForestSuggestion[] {
    const { request } = this.state
    return (request.kind === 'failed' && storedOffer(this.state) === null && request.alternatives?.suggestions) || []
  }

  /** The failure and, after a refusal, what to open instead. All of it is in the
   *  alert, so a screen reader hears the words along with the message. */
  private renderAlert() {
    const message = this.alertText()
    if (!message) return nothing
    const stored = storedOffer(this.state)
    const suggestions = this.suggestions()
    return html`<div id="forest-alert-text">${message}</div>
      ${stored === null
        ? nothing
        : html`<button
            class="primary show-stored"
            data-testid="forest-show-stored"
            @click=${() => this.emit({ type: 'show-stored', maxHops: stored })}
          >${getString('forest-show-stored', { n: stored })}</button>`}
      ${suggestions.length === 0
        ? nothing
        : html`<ul class="suggestions" role="list" aria-labelledby="forest-alert-text" data-testid="forest-suggestions">
            ${suggestions.map(s => html`<li><a href=${suggestionHref(s)}>${s.word}</a></li>`)}
          </ul>`}`
  }

  /** Forge, or New forest over a shown one. Held still in flight and while no
   *  new forest can be made: aria-disabled, not disabled, so it keeps focus. */
  private renderPrimary() {
    const loadingNow = inFlight(this.state)
    const blocked = forgeBlocked(this.state)
    const label = this.state.content.kind === 'forest' ? getString('forest-forge-new') : getString('forest-forge')
    return html`<button
      class=${blocked ? 'primary blocked' : 'primary'}
      data-testid="forest-primary"
      aria-disabled=${loadingNow || blocked ? 'true' : 'false'}
      aria-describedby=${blocked ? 'forest-alert-text' : nothing}
      @click=${this.onPrimary}
    >${loadingNow && !readingStored(this.state) ? getString('forest-forging') : label}</button>`
  }

  private onBrowse(step: 1 | -1): void {
    if (!canBrowse(this.state)) return
    this.emit({ type: 'browse', step })
  }

  /** Previous and Next through the word's saved forests. Shown while a list
   *  offers another forest; inert (not removed) during a request, so focus stays put. */
  private renderSaved() {
    const { saved, savedIndex, content } = this.state
    if (content.kind !== 'forest' || saved.length === 0 || (saved.length === 1 && savedIndex === 0)) return nothing
    const inert = !canBrowse(this.state)
    const position = savedIndex === null
      ? getString('forest-saved-count', { total: saved.length })
      : getString('forest-saved-position', { index: savedIndex + 1, total: saved.length })
    return html`
      <div class="saved" role="group" aria-label=${getString('forest-saved-label')} data-testid="forest-saved">
        <button
          data-testid="forest-saved-prev"
          aria-label=${getString('forest-saved-prev')}
          aria-disabled=${inert ? 'true' : 'false'}
          @click=${() => this.onBrowse(-1)}
        ><span aria-hidden="true">‹</span></button>
        <span data-testid="forest-saved-position">${position}</span>
        <button
          data-testid="forest-saved-next"
          aria-label=${getString('forest-saved-next')}
          aria-disabled=${inert ? 'true' : 'false'}
          @click=${() => this.onBrowse(1)}
        ><span aria-hidden="true">›</span></button>
      </div>`
  }

  /** The phone sheet's grab handle: press to minimise or restore. */
  private renderHandle() {
    const min = this.sheet === 'min'
    return html`<button
      class="sheet-handle"
      data-testid="forest-sheet-handle"
      aria-label=${min ? getString('forest-sheet-restore') : getString('forest-sheet-minimise')}
      aria-expanded=${min ? 'false' : 'true'}
      @click=${this.onHandle}
    ><span class="grip" aria-hidden="true"></span></button>`
  }

  private renderItem(e: ForestEndpoint) {
    const target = this.pathTarget(e)
    const pressed = sameTarget(this.state.selection, target)
    const live = e.score >= LIVE_SCORE
    return html`
      <li
        class="item"
        data-testid="forest-item"
        ?data-lit=${this.lit?.has(pathKey(e)) ?? false}
        @pointerenter=${(ev: PointerEvent) => { if (ev.pointerType !== 'touch') this.emit({ type: 'hover', target }) }}
        @pointerleave=${(ev: PointerEvent) => { if (ev.pointerType !== 'touch') this.emit({ type: 'hover', target: null }) }}
        @focusin=${() => this.emit({ type: 'focus', target })}
        @focusout=${(ev: FocusEvent) => {
          // Moving between this item's own buttons keeps its path lit.
          if (!(ev.currentTarget as HTMLElement).contains(ev.relatedTarget as Node | null)) this.emit({ type: 'focus', target: null })
        }}
      >
        <div class="item-head">
          <h3>${e.id}</h3>
          <span class="score">
            ${live ? html`<span class="live"><span class="live-mark" aria-hidden="true">✦ </span>${getString('forest-live')}</span>` : nothing}
            <span aria-hidden="true">${e.score}/10</span>
            <span class="vh">${getString('forest-score', { score: e.score })}</span>
          </span>
        </div>
        <p class="line">${displayLine(e.line, e.path[0] ?? '', e.path.at(-1) ?? e.id)}</p>
        <ol class="path" aria-label=${getString('forest-path-label', { source: e.path[0], endpoint: e.id })}>
          ${e.path.map((word, i) => html`
            <li>
              <span class="word">${word}</span>
              ${i < e.grounds.length
                ? html`<span class="ground"><span class="vh">${getString('forest-joined-by')} </span><span class="ground-text">${e.grounds[i]}</span></span>`
                : nothing}
            </li>`)}
        </ol>
        <div class="actions">
          <button
            data-testid="forest-highlight"
            aria-pressed=${pressed ? 'true' : 'false'}
            aria-label=${getString('forest-highlight-name', { endpoint: e.id })}
            @click=${() => this.emit({ type: 'select', target })}
          >${getString('forest-highlight')}</button>
          <button
            data-testid="forest-lookup"
            aria-label=${getString('forest-lookup-name', { endpoint: e.id })}
            @click=${() => this.dispatchEvent(new CustomEvent('mf-forest-lookup', { detail: { word: e.id }, bubbles: true, composed: true }))}
          >${getString('forest-lookup')}</button>
        </div>
      </li>`
  }

  render() {
    const { request, content, word, onGraph } = this.state
    const loadingNow = inFlight(this.state)
    const refused = forgeBlocked(this.state)
    const response = this.forestResponse(this.state)
    const status = this.statusText()

    return html`
      <section aria-labelledby="forest-heading" ?data-refused=${refused} @keydown=${this.onKeydown}>
      <div
        class="head"
        @pointerdown=${this.onDragStart}
        @pointermove=${this.onDragMove}
        @pointerup=${this.onDragEnd}
        @pointercancel=${this.onDragEnd}
      >
        ${this.renderHandle()}
        <div class="title-row">
          <h2 id="forest-heading" tabindex="-1">${getString('forest-heading')}</h2>
          ${response
            ? html`<button
                class="sheet-toggle"
                data-testid="forest-sheet-toggle"
                aria-expanded=${this.sheetOpen ? 'true' : 'false'}
                aria-controls="forest-body"
                @click=${() => { this.sheetOpen = !this.sheetOpen }}
              >${this.sheetOpen ? getString('forest-sheet-hide') : getString('forest-sheet-show', { n: response.endpoints.length })}</button>`
            : nothing}
        </div>

        <div class="controls">
          <div class="steps">
            <label for="forest-steps">${getString('forest-max-steps')}</label>
            <select
              id="forest-steps"
              @change=${(e: Event) => this.emit({ type: 'set-max-hops', maxHops: Number((e.target as HTMLSelectElement).value) })}
            >
              ${HOP_OPTIONS.map(n => html`<option value=${n}>${getString('forest-steps-option', { n })}</option>`)}
            </select>
          </div>
          ${this.renderPrimary()}
          ${loadingNow
            ? html`<button class="secondary" data-testid="forest-cancel" @click=${this.onCancel}>${getString('forest-cancel')}</button>`
            : nothing}
        </div>

        ${this.renderSaved()}

        ${response
          ? html`<label class="on-graph" for="forest-on-graph">
              <input
                id="forest-on-graph"
                type="checkbox"
                .checked=${onGraph}
                @change=${(e: Event) => this.emit({ type: 'set-on-graph', onGraph: (e.target as HTMLInputElement).checked })}
              >${getString('forest-show-on-graph')}
            </label>`
          : nothing}

        <div class="status" role="status" aria-live="polite" aria-atomic="true">${status
          ? html`${loadingNow ? html`<span class="ring" aria-hidden="true"></span>` : nothing}<span>${status}</span>`
          : nothing}</div>
        <div class=${refused ? 'alert calm' : 'alert'} role="alert">${this.renderAlert()}</div>
      </div>

      <div
        class="body"
        id="forest-body"
        data-testid="forest-body"
        ?data-has-list=${!!response}
      >
        ${response
          ? html`
            <p class="legend"><span class="legend-mark" aria-hidden="true">✦ </span>${getString('forest-legend')}</p>
            <ol class="list" aria-label=${getString('forest-list-label', { word })}>
              ${response.endpoints.map(e => this.renderItem(e))}
            </ol>`
          : content.kind === 'none' && request.kind === 'idle'
            ? html`<p class="intro">${getString('forest-intro', { word })}</p>`
            : nothing}
      </div>
      </section>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'mf-forest-panel': MfForestPanel
  }
}
