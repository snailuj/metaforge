import { LitElement, html, css, nothing } from 'lit'
import { customElement, state } from 'lit/decorators.js'

export type ToastTone = 'status' | 'alert'

@customElement('mf-toast')
export class MfToast extends LitElement {
  static styles = css`
    :host {
      position: fixed;
      bottom: var(--space-xl, 2rem);
      left: 50%;
      transform: translateX(-50%);
      z-index: 100;
      pointer-events: none;
    }

    .toast {
      background: var(--colour-accent-gold, #d4af37);
      color: var(--colour-bg-primary, #1a1a2e);
      padding: var(--space-xs, 0.25rem) var(--space-md, 1rem);
      border-radius: var(--hud-radius, 4px);
      font-family: var(--font-body, serif);
      font-size: 0.9rem;
      opacity: 0;
    }

    .toast.visible {
      opacity: 1;
    }

    @media (prefers-reduced-motion: no-preference) {
      .toast { transition: opacity 0.2s ease; }
    }

    .vh {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `

  @state() private message = ''
  @state() private visible = false
  @state() private tone: ToastTone = 'status'
  private hideTimer: ReturnType<typeof setTimeout> | null = null

  /** 'alert' is for failures: read out at once instead of politely. */
  show(message: string, duration = 1500, tone: ToastTone = 'status') {
    this.message = message
    this.tone = tone
    this.visible = true

    if (this.hideTimer) clearTimeout(this.hideTimer)
    this.hideTimer = setTimeout(() => {
      this.visible = false
    }, duration)
  }

  disconnectedCallback(): void {
    super.disconnectedCallback()
    if (this.hideTimer) clearTimeout(this.hideTimer)
  }

  render() {
    // Both live regions stay in the page so a change to either is announced;
    // an alert is painted in the one toast but read only from its own region.
    const alert = this.tone === 'alert'
    return html`
      <div class="toast ${this.visible ? 'visible' : ''}" role="status" aria-live="polite"
        aria-hidden=${alert ? 'true' : nothing}>${this.message}</div>
      <div class="vh" role="alert">${alert && this.visible ? this.message : ''}</div>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'mf-toast': MfToast
  }
}
