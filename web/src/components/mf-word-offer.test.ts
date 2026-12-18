import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/strings', () => ({
  onStringsLoaded: () => () => {},
  getString: vi.fn((id: string, args?: Record<string, string | number>) =>
    id === 'wotd-offer-link' ? `Try it with ${args?.word}` : id === 'wotd-offer-rest' ? ', the Metaforge word of the day.' : id),
}))

import './mf-word-offer'
import type { MfWordOffer } from './mf-word-offer'

// Rule: the offer stays out of sight until its delay has passed, then shows one
// link that opens the word as a search.
describe('mf-word-offer', () => {
  let el: MfWordOffer

  beforeEach(async () => {
    vi.useFakeTimers()
    el = document.createElement('mf-word-offer') as MfWordOffer
    el.word = 'ember'
    el.delayMs = 3000
    document.body.appendChild(el)
    await el.updateComplete
  })

  afterEach(() => {
    el.remove()
    vi.useRealTimers()
  })

  const offer = () => el.shadowRoot!.querySelector('.offer') as HTMLElement | null
  const link = () => el.shadowRoot!.querySelector('a') as HTMLAnchorElement | null

  it('is not shown before the delay', async () => {
    vi.advanceTimersByTime(2999)
    await el.updateComplete
    expect(offer()).not.toBeNull()
    expect(offer()!.classList.contains('shown')).toBe(false)
    expect(offer()!.getAttribute('aria-hidden')).toBe('true')
    expect(link()!.tabIndex).toBe(-1)
  })

  it('shows after the delay, with the link text and the rest of the line', async () => {
    vi.advanceTimersByTime(3000)
    await el.updateComplete
    expect(offer()!.classList.contains('shown')).toBe(true)
    expect(offer()!.hasAttribute('aria-hidden')).toBe(false)
    expect(link()!.tabIndex).toBe(0)
    expect(link()!.textContent!.trim()).toBe('Try it with ember')
    expect(offer()!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Try it with ember, the Metaforge word of the day.')
  })

  it('waits 8 seconds by default, so a visitor here to think is left alone', () => {
    expect((document.createElement('mf-word-offer') as MfWordOffer).delayMs).toBe(8000)
  })

  it('links to the word as a plain search link', async () => {
    expect(link()!.getAttribute('href')).toBe('#/word/ember')
  })

  it('encodes a word that needs it', async () => {
    el.word = "jack-o'-lantern"
    await el.updateComplete
    expect(link()!.getAttribute('href')).toBe(`#/word/${encodeURIComponent("jack-o'-lantern")}`)
  })

  it('stops its timer when removed', async () => {
    el.remove()
    expect(vi.getTimerCount()).toBe(0)
    document.body.appendChild(el) // afterEach removes it again
  })
})
