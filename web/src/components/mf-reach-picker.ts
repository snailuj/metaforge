import { LitElement, html, svg, css, nothing } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { getString } from '@/lib/strings'
import { StringsController } from '@/lib/strings-controller'
import type { Reach } from '@/lib/settings'

// How far a search or a clicked word reaches: a dot (the word) and three rings
// spreading out from it, lit out to the current reach. Each ring is its own
// 44 px button in a radio group. The picker only asks: it emits mf-reach-change
// and shows whatever reach its owner passes back. The state machine and the
// UX floor record are in docs/designs/reach-picker.md.

/**
 * Each ring's level, its name (a literal id, so the strings audit can read it),
 * and its marks in a 44 px box: the ring, the stretch of track that runs in to it
 * from the ring before (drawn over the box before, where the space between them
 * is), and where the bead sits when it is the current reach.
 */
const RINGS: ReadonlyArray<{ reach: Reach; name: () => string; arc: string; track: string | null; beadX: number }> = [
  // A whole ring round the dot: the word's own close words.
  { reach: 1, name: () => getString('reach-close'), arc: 'M20 14a8 8 0 1 1 0 16a8 8 0 1 1 0 -16', track: null, beadX: 28 },
  // Wider arcs further out, as ripples spread from where a stone went in.
  { reach: 2, name: () => getString('reach-neighbours'), arc: 'M16 11A13.1 13.1 0 0 1 16 33', track: 'M-16 22H22', beadX: 22 },
  { reach: 3, name: () => getString('reach-further'), arc: 'M15.5 8A18.3 18.3 0 0 1 15.5 36', track: 'M-22 22H22', beadX: 22 },
]

/** The radio pattern's arrows: forward is Right or Down, back is Left or Up. Right and Left swap in right-to-left text. */
const STEP: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

/** How long the words stay after a choice, ms: long enough to read two short lines. */
export const NAMING_MS = 1600

/** Right-to-left by the nearest dir attribute, across shadow roots, as :dir() reads it. */
function rightToLeft(start: Node): boolean {
  for (let node: Node | null = start; node; node = node.parentNode ?? (node as ShadowRoot).host ?? null) {
    if (node instanceof Element && node.hasAttribute('dir')) return node.getAttribute('dir')!.toLowerCase() === 'rtl'
  }
  return false
}

@customElement('mf-reach-picker')
export class MfReachPicker extends LitElement {
  // Renders before the strings file loads; re-render when it does.
  protected readonly strings = new StringsController(this)

  static styles = css`
    :host {
      display: inline-block;
      position: relative;
      flex: none;
    }
    .rings {
      display: flex;
    }
    /* Over the graph the rings sit on a plate as tall as the home button's disc. */
    :host([plate]) .rings {
      position: relative;
      isolation: isolate;
    }
    :host([plate]) .rings::before {
      content: '';
      position: absolute;
      inset-block: 6px;
      inset-inline: 0;
      z-index: -1;
      border: 1px solid var(--colour-accent-gold-dim);
      border-radius: 999px;
      /* Opaque, so a word it covers is hidden rather than showing through the rings. */
      background: var(--colour-bg-secondary);
    }
    .ring {
      position: static;
      display: grid;
      place-items: center;
      inline-size: 44px;
      block-size: 44px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: none;
      color: var(--colour-accent-gold);
      cursor: pointer;
    }
    .ring:focus-visible {
      outline: 2px solid var(--colour-accent-gold);
      outline-offset: -5px;
    }
    svg {
      display: block;
      overflow: visible;
      /* A track drawn over the box before must not take that box's clicks. */
      pointer-events: none;
    }
    .track {
      fill: none;
      stroke: var(--colour-accent-gold-dim);
      stroke-width: 1;
    }
    .lit .track {
      stroke: currentColor;
      stroke-width: 1.5;
    }
    .arc {
      fill: none;
      stroke: currentColor;
      stroke-linecap: round;
      /* Unlit: a thin dotted ring, so a lit ring differs in shape as well as colour. */
      stroke-width: 1.3;
      stroke-dasharray: 0.5 3.2;
    }
    .lit .arc {
      stroke-width: 2;
      stroke-dasharray: none;
    }
    .dot {
      fill: currentColor;
    }
    .bead {
      fill: currentColor;
      stroke: var(--colour-bg-primary);
      stroke-width: 1.5;
      visibility: hidden;
    }
    [aria-checked='true'] .bead {
      visibility: visible;
    }
    /* Words: the question and the ring's name, under the rings (or over them,
       where the owner asks), while a ring is hovered, keyboard-focused, or just chosen. */
    .caption {
      position: absolute;
      inset-block-start: calc(100% + var(--space-xs, 0.25rem));
      inset-inline-end: 0;
      display: none;
      padding-block: var(--space-xs, 0.25rem);
      padding-inline: var(--space-sm, 0.5rem);
      border: var(--hud-border);
      border-radius: var(--hud-radius, 4px);
      /* Opaque: over the graph, a word drawn under the caption must not show through. */
      background: var(--colour-bg-secondary);
      text-align: end;
      white-space: nowrap;
      pointer-events: none;
      z-index: 1;
    }
    :host([caption-above]) .caption {
      inset-block-start: auto;
      inset-block-end: calc(100% + var(--space-xs, 0.25rem));
    }
    .caption-label {
      display: block;
      color: var(--colour-text-secondary);
      font-family: var(--font-heading, serif);
      font-size: 0.75rem;
      letter-spacing: 0.04em;
    }
    .caption-name {
      display: block;
      color: var(--colour-text-primary);
      font-family: var(--font-body, serif);
      font-style: italic;
      font-size: 1rem;
    }
    .ring:focus-visible .caption,
    .naming .ring[aria-checked='true'] .caption {
      display: block;
    }
    @media (hover: hover) {
      .ring:hover .caption {
        display: block;
      }
      /* The hovered ring's words win over a focused ring's. */
      .rings:hover .ring:not(:hover) .caption {
        display: none;
      }
      /* Preview: the rings out to the hovered one show solid, the rest fade back. */
      .ring:hover .arc,
      .rings:has(.ring:nth-child(2):hover) .ring:nth-child(1) .arc,
      .rings:has(.ring:nth-child(3):hover) .ring:nth-child(-n + 2) .arc {
        stroke-dasharray: none;
      }
      .ring:hover .track,
      .rings:has(.ring:nth-child(3):hover) .ring:nth-child(2) .track {
        stroke: currentColor;
      }
      .rings:has(.ring:nth-child(1):hover) .ring:nth-child(n + 2),
      .rings:has(.ring:nth-child(2):hover) .ring:nth-child(3) {
        opacity: 0.45;
      }
      .ring:hover {
        background: radial-gradient(circle, color-mix(in srgb, var(--colour-accent-gold) 16%, transparent) 0 15px, transparent 16px);
      }
    }
    :host(:dir(rtl)) svg {
      transform: scaleX(-1);
    }
    @media (prefers-reduced-motion: no-preference) {
      .ring {
        transition: opacity 160ms ease;
      }
      .arc {
        transition: stroke-width 160ms ease;
      }
    }
  `

  /** The reach the owner holds; the picker shows it and never changes it itself. */
  @property({ type: Number }) reach: Reach = 2
  /** Put the words over the rings rather than under them (beside a word on the graph, away from it). */
  @property({ type: Boolean, reflect: true, attribute: 'caption-above' }) captionAbove = false

  /** Just chosen here: the current ring's words show, as a tap shows no hover or focus. */
  @state() private naming = false
  private namingTimer: ReturnType<typeof setTimeout> | undefined

  disconnectedCallback(): void {
    super.disconnectedCallback()
    clearTimeout(this.namingTimer)
    this.naming = false
  }

  /** Focus the ring for the current reach, the group's one tab stop. */
  focusChosen(): void {
    this.renderRoot.querySelector<HTMLButtonElement>(`[data-reach="${this.reach}"]`)?.focus()
  }

  /** Ask the owner for a reach. The ring already chosen asks for nothing: choosing it again changes nothing. */
  private choose(reach: Reach): void {
    if (reach === this.reach) return
    console.debug('[mf-reach-picker] chose', { reach, from: this.reach })
    this.dispatchEvent(new CustomEvent('mf-reach-change', { detail: { reach }, bubbles: true, composed: true }))
    this.naming = true
    clearTimeout(this.namingTimer)
    this.namingTimer = setTimeout(() => { this.naming = false }, NAMING_MS)
  }

  /** An arrow moves focus to the next or previous ring, round the ends, and chooses it. */
  private readonly onKeydown = (e: KeyboardEvent): void => {
    const step = STEP[e.key]
    if (!step) return
    e.preventDefault()
    const from = Number((e.target as HTMLElement).dataset?.reach) || this.reach
    const across = e.key === 'ArrowLeft' || e.key === 'ArrowRight'
    const forward = across && rightToLeft(this) ? -step : step
    const to = ((from - 1 + forward + 3) % 3) + 1 as Reach
    this.renderRoot.querySelector<HTMLButtonElement>(`[data-reach="${to}"]`)?.focus()
    this.choose(to)
  }

  private renderRing(ring: (typeof RINGS)[number]) {
    const current = ring.reach === this.reach
    const name = ring.name()
    return html`
      <button
        type="button"
        class="ring ${ring.reach <= this.reach ? 'lit' : ''}"
        role="radio"
        data-reach=${ring.reach}
        aria-checked=${current ? 'true' : 'false'}
        aria-label=${name}
        tabindex=${current ? 0 : -1}
        @click=${() => this.choose(ring.reach)}
      >
        <svg aria-hidden="true" viewBox="0 0 44 44" width="44" height="44">
          ${ring.track ? svg`<path class="track" d=${ring.track} />` : nothing}
          ${ring.reach === 1 ? svg`<circle class="dot" cx="20" cy="22" r="3.2" />` : nothing}
          <path class="arc" d=${ring.arc} />
          <circle class="bead" cx=${ring.beadX} cy="22" r="2.8" />
        </svg>
        <span class="caption" aria-hidden="true">
          <span class="caption-label">${getString('reach-label')}</span>
          <span class="caption-name">${name}</span>
        </span>
      </button>
    `
  }

  render() {
    return html`<div class="rings ${this.naming ? 'naming' : ''}" role="radiogroup" aria-label=${getString('reach-label')} @keydown=${this.onKeydown}>${RINGS.map(r => this.renderRing(r))}</div>`
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'mf-reach-picker': MfReachPicker
  }
}
