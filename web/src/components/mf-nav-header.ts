import { LitElement, html, css, nothing } from 'lit'
import { customElement, property } from 'lit/decorators.js'
import { HOME_HASH } from '@/graph/deep-link'

/**
 * The bar across the top of the page. The name links to the front page; the
 * search (default slot) sits in the middle and the source link (slot "end") at
 * the end. mf-app owns what it slots in, and decides what the front page means:
 * this only says it was asked for, with `mf-home`.
 */
@customElement('mf-nav-header')
export class MfNavHeader extends LitElement {
  static styles = css`
    :host {
      display: block;
      position: absolute;
      inset-block-start: 0;
      inset-inline: 0;
      z-index: 30;
    }

    /* 3.5rem: the panels below sit one --space-md under this (--header-block-size).
       The middle column is the search box's width, centred over the filters. */
    header {
      position: relative;
      box-sizing: border-box;
      display: grid;
      grid-template-columns: 1fr minmax(0, 30rem) 1fr;
      align-items: center;
      column-gap: var(--space-md, 1rem);
      min-block-size: 3.5rem;
      padding-block: var(--space-xs, 0.25rem);
      padding-inline: var(--space-md, 1rem);
      background: var(--colour-panel-deep);
      border-block-end: var(--hud-border);
      backdrop-filter: blur(10px);
    }

    /* A gold hairline that fades at both ends, over the plain border. */
    header::after {
      content: '';
      position: absolute;
      inset-inline: 12%;
      inset-block-end: -1px;
      block-size: 1px;
      background: linear-gradient(to right, transparent, var(--colour-accent-gold-dim), transparent);
      pointer-events: none;
    }

    .home {
      justify-self: start;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: var(--space-sm, 0.5rem);
      min-block-size: 2.75rem;
      min-inline-size: 2.75rem;
      padding-inline: var(--space-sm, 0.5rem);
      border: 1px solid transparent;
      border-radius: var(--hud-radius, 4px);
      color: var(--colour-text-primary);
      font-family: var(--font-heading, serif);
      font-size: 1.25rem;
      letter-spacing: 0.03em;
      text-decoration: none;
      white-space: nowrap;
    }

    .home:hover { color: var(--colour-accent-gold); }

    .home:focus-visible {
      outline: 2px solid var(--colour-accent-gold);
      outline-offset: 2px;
    }

    .emblem {
      inline-size: 1.5rem;
      block-size: 1.5rem;
      flex: none;
      color: var(--colour-accent-gold);
    }

    .middle {
      min-inline-size: 0;
    }

    /* Room for the search box's link control, which sits just past its end edge. */
    .end {
      display: flex;
      justify-content: flex-end;
      padding-inline-start: 2.75rem;
    }

    @media (prefers-reduced-motion: no-preference) {
      .home { transition: color 0.15s ease, border-color 0.15s ease; }
    }

    /* Phone: the name folds into its emblem, a 44px button, so the search keeps
       its width. The source link sits at the bottom of the page instead. */
    @media (max-width: 768px) {
      header {
        display: flex;
        gap: var(--space-sm, 0.5rem);
        padding-inline: var(--space-sm, 0.5rem);
      }

      .home {
        flex: none;
        padding-inline: 0;
        background: var(--colour-panel-deep);
        border: var(--hud-border);
      }

      .home:hover { border-color: var(--colour-accent-gold-dim); }

      .wordmark { display: none; }

      .middle { flex: 1; }

      .end { display: none; }
    }
  `

  /** The front page is on show: the link is the current page. */
  @property({ type: Boolean }) current = false
  /** The visible name. */
  @property() name = ''
  /** The link's spoken name; it starts with the visible one. */
  @property() label = ''

  /** A press with a modifier key or another button opens the link the
   *  browser's way (a new tab or window); a plain press stays in the app. */
  private handleClick = (e: MouseEvent): void => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    this.dispatchEvent(new CustomEvent('mf-home', { bubbles: true, composed: true }))
  }

  render() {
    return html`
      <header>
        <a class="home" href=${HOME_HASH} aria-label=${this.label} title=${this.label}
          aria-current=${this.current ? 'page' : nothing}
          @click=${this.handleClick}
        ><svg class="emblem" aria-hidden="true" viewBox="0 0 24 24">
          <ellipse cx="12" cy="12" rx="10.25" ry="4.25" transform="rotate(-24 12 12)" fill="none" stroke="currentColor" stroke-width="1.3" />
          <circle cx="12" cy="12" r="3.4" fill="currentColor" />
          <circle cx="19.06" cy="6.56" r="1.35" fill="currentColor" />
        </svg><span class="wordmark">${this.name}</span></a>
        <div class="middle"><slot></slot></div>
        <div class="end"><slot name="end"></slot></div>
      </header>
    `
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'mf-nav-header': MfNavHeader
  }
}
