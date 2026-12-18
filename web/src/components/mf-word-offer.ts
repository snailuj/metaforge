import { LitElement, html, css, nothing } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { getString } from '@/lib/strings'
import { StringsController } from '@/lib/strings-controller'

/**
 * "Try it with <word>, our word of the day." under the empty page's prompt.
 * It waits `delayMs` before fading in, so a visitor who already knows what to
 * type is not distracted. Until then it is hidden from screen readers and the
 * Tab order, so nothing points at an invisible link.
 */
@customElement('mf-word-offer')
export class MfWordOffer extends LitElement {
  // Renders before the strings file loads; re-render when it does.
  protected readonly strings = new StringsController(this)

  static styles = css`
    :host { display: block; }

    .offer {
      margin: 0.75rem 0 0;
      font-size: 0.95rem;
      opacity: 0;
      transition: opacity 600ms ease-in;
    }

    .offer.shown { opacity: 1; }

    a {
      color: var(--colour-accent-gold, #d4af37);
      text-decoration: underline dotted;
      text-underline-offset: 0.2em;
      border-radius: 2px;
    }

    a:hover { color: var(--colour-text-primary, #e8e0d0); }

    a:focus-visible {
      outline: 2px solid var(--colour-accent-gold, #d4af37);
      outline-offset: 2px;
    }

    @media (prefers-reduced-motion: reduce) {
      .offer { transition: none; }
    }
  `

  @property() word = ''
  @property({ type: Number }) delayMs = 8000
  @state() private shown = false
  private timer: ReturnType<typeof setTimeout> | null = null

  connectedCallback(): void {
    super.connectedCallback()
    this.timer = setTimeout(() => {
      this.timer = null
      this.shown = true
      console.debug('[mf-word-offer] shown', { word: this.word })
    }, this.delayMs)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  render() {
    return html`
      <p class="offer ${this.shown ? 'shown' : ''}" aria-hidden=${this.shown ? nothing : 'true'}>
        <a href="#/word/${encodeURIComponent(this.word)}" tabindex=${this.shown ? 0 : -1}
          >${getString('wotd-offer-link', { word: this.word })}</a
        >${getString('wotd-offer-rest')}
      </p>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'mf-word-offer': MfWordOffer
  }
}
