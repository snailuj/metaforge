import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { resetStrings } from '@/lib/strings'
import { MfReachPicker } from './mf-reach-picker'

// With no strings loaded, getString returns each id, so every word the picker
// shows reads as its id here: a word typed into the source would show as itself.
const RING_IDS = ['reach-close', 'reach-neighbours', 'reach-further']

describe('MfReachPicker', () => {
  let el: MfReachPicker

  const group = () => el.shadowRoot!.querySelector<HTMLElement>('[role="radiogroup"]')!
  const rings = () => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  const checked = () => rings().filter(r => r.getAttribute('aria-checked') === 'true').map(r => r.getAttribute('aria-label'))

  beforeEach(async () => {
    resetStrings()
    el = new MfReachPicker()
    document.body.appendChild(el)
    await el.updateComplete
  })

  afterEach(() => {
    el.remove()
  })

  // Rule: the picker is one named radio group of three rings, and exactly the ring
  // for the reach it is given is checked and is the group's one tab stop.
  it('is a radio group named for the question, with one ring per reach, named in order', () => {
    expect(group().getAttribute('aria-label')).toBe('reach-label')
    expect(rings().map(r => r.getAttribute('aria-label'))).toEqual(RING_IDS)
    expect(rings().every(r => r.tagName === 'BUTTON' && r.type === 'button')).toBe(true)
  })

  it('checks the ring for its reach, and only that ring takes Tab', async () => {
    for (const reach of [1, 2, 3] as const) {
      el.reach = reach
      await el.updateComplete
      expect(checked()).toEqual([RING_IDS[reach - 1]])
      expect(rings().map(r => r.tabIndex)).toEqual([1, 2, 3].map(n => (n === reach ? 0 : -1)))
    }
  })

  // Rule: every word the picker shows or speaks comes from the strings file.
  it('shows and speaks only words from the strings file', () => {
    const ids = new Set(['reach-label', ...RING_IDS])
    const root = el.shadowRoot!
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const words: string[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent!.trim()
      if (text) words.push(text)
    }
    root.querySelectorAll('[aria-label], [title], [alt], [placeholder]').forEach(e => {
      for (const a of ['aria-label', 'title', 'alt', 'placeholder']) if (e.hasAttribute(a)) words.push(e.getAttribute(a)!)
    })
    // Reached the state: the question and all three names are there to read.
    expect(new Set(words)).toEqual(ids)
  })

  it('lights the rings out to its reach and no further', async () => {
    el.reach = 2
    await el.updateComplete
    expect(rings().map(r => r.classList.contains('lit'))).toEqual([true, true, false])
    el.reach = 1
    await el.updateComplete
    expect(rings().map(r => r.classList.contains('lit'))).toEqual([true, false, false])
  })
})
