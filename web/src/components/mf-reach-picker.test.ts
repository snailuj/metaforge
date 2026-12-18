import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { resetStrings } from '@/lib/strings'
import { MfReachPicker, NAMING_MS } from './mf-reach-picker'

// With no strings loaded, getString returns each id, so every word the picker
// shows reads as its id here: a word typed into the source would show as itself.
const RING_IDS = ['reach-close', 'reach-neighbours', 'reach-further']

describe('MfReachPicker', () => {
  let el: MfReachPicker
  let listening: AbortController

  const group = () => el.shadowRoot!.querySelector<HTMLElement>('[role="radiogroup"]')!
  const rings = () => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  const checked = () => rings().filter(r => r.getAttribute('aria-checked') === 'true').map(r => r.getAttribute('aria-label'))

  beforeEach(async () => {
    resetStrings()
    listening = new AbortController()
    el = new MfReachPicker()
    // Inside another element's shadow root, as both of its owners hold it.
    const owner = document.createElement('div')
    owner.attachShadow({ mode: 'open' }).appendChild(el)
    document.body.appendChild(owner)
    await el.updateComplete
  })

  afterEach(() => {
    listening.abort()
    ;(el.getRootNode() as ShadowRoot).host.remove()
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

  /** Every mf-reach-change that leaves the picker's host, as it would reach an owner
   *  outside its shadow root. An owner that keeps the reach passes each one back. */
  function heard(owner: 'keeps' | 'ignores' = 'ignores'): number[] {
    const got: number[] = []
    document.body.addEventListener('mf-reach-change', e => {
      const { reach } = (e as CustomEvent<{ reach: 1 | 2 | 3 }>).detail
      got.push(reach)
      if (owner === 'keeps') el.reach = reach
    }, { signal: listening.signal })
    return got
  }

  // Rule: choosing a ring emits mf-reach-change with that ring's reach, and
  // choosing the current ring emits nothing.
  it('asks for the reach of the ring chosen, out past its own shadow root', async () => {
    el.reach = 1
    await el.updateComplete
    const got = heard()
    rings()[2].click()
    rings()[1].click()
    expect(got).toEqual([3, 2])
  })

  it('asks for nothing when the current ring is chosen again', async () => {
    el.reach = 2
    await el.updateComplete
    const got = heard()
    rings()[1].click()
    rings()[1].click()
    expect(got).toEqual([])
    rings()[0].click() // the negative twin: another ring is heard
    expect(got).toEqual([1])
  })

  it('shows the reach its owner holds, not the one it asked for', async () => {
    el.reach = 2
    await el.updateComplete
    rings()[2].click()
    await el.updateComplete
    expect(checked()).toEqual(['reach-neighbours'])
  })

  /** Press a key on the ring that has focus, as a keyboard would. */
  function press(key: string): KeyboardEvent {
    const target = (el.shadowRoot!.activeElement ?? rings()[el.reach - 1]) as HTMLElement
    const e = new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true })
    target.dispatchEvent(e)
    return e
  }
  const focusedName = () => el.shadowRoot!.activeElement?.getAttribute('aria-label')

  // Rule: keyboard alone can reach the picker and change the reach: arrows move
  // to the next or previous ring, round the ends, and choose it.
  it('moves to the next ring and asks for it on Right or Down, and back on Left or Up', async () => {
    el.reach = 2
    await el.updateComplete
    rings()[1].focus()
    expect(focusedName()).toBe('reach-neighbours') // reached the state: the checked ring has focus
    const got = heard('keeps')
    const e = press('ArrowRight')
    expect(e.defaultPrevented).toBe(true)
    expect(focusedName()).toBe('reach-further')
    press('ArrowLeft')
    expect(focusedName()).toBe('reach-neighbours')
    press('ArrowDown')
    press('ArrowUp')
    expect(got).toEqual([3, 2, 3, 2])
  })

  it('goes round from the last ring to the first, and from the first to the last', async () => {
    el.reach = 3
    await el.updateComplete
    rings()[2].focus()
    const got = heard('keeps')
    press('ArrowRight')
    expect(focusedName()).toBe('reach-close')
    press('ArrowLeft')
    expect(focusedName()).toBe('reach-further')
    expect(got).toEqual([1, 3])
  })

  it('swaps Right and Left in right-to-left text, where the rings spread leftward', async () => {
    document.documentElement.dir = 'rtl'
    try {
      el.reach = 2
      await el.updateComplete
      rings()[1].focus()
      const got = heard('keeps')
      press('ArrowLeft')
      expect(focusedName()).toBe('reach-further')
      press('ArrowRight')
      press('ArrowDown') // Up and Down keep their meaning
      expect(got).toEqual([3, 2, 3])
    } finally {
      document.documentElement.removeAttribute('dir')
    }
  })

  it('leaves other keys alone', async () => {
    rings()[1].focus()
    const got = heard()
    const e = press('a')
    expect(e.defaultPrevented).toBe(false)
    expect(got).toEqual([])
    expect(focusedName()).toBe('reach-neighbours')
  })

  // Rule: a ring chosen by touch, which shows no hover or focus, still names the
  // new reach for a moment; a reach changed elsewhere names nothing here.
  describe('the words after a choice', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })
    const naming = () => el.shadowRoot!.querySelector('.rings')!.classList.contains('naming')
    // Until no update asks for another, so a change made while updating shows too.
    const settled = async () => { while (!(await el.updateComplete)); }

    it('names the chosen reach for a moment after a ring is chosen', async () => {
      heard('keeps')
      expect(naming()).toBe(false) // a clean start names nothing
      rings()[2].click()
      await el.updateComplete
      expect(naming()).toBe(true)
      expect(checked()).toEqual(['reach-further'])
      vi.advanceTimersByTime(NAMING_MS - 1)
      await el.updateComplete
      expect(naming()).toBe(true)
      vi.advanceTimersByTime(1)
      await el.updateComplete
      expect(naming()).toBe(false)
    })

    it('starts the moment again when another ring is chosen in it', async () => {
      heard('keeps')
      rings()[2].click()
      vi.advanceTimersByTime(NAMING_MS - 100)
      rings()[0].click()
      vi.advanceTimersByTime(NAMING_MS - 1)
      await el.updateComplete
      expect(naming()).toBe(true)
    })

    it('names nothing for the current ring chosen again, or a reach changed elsewhere', async () => {
      heard('keeps')
      rings()[1].click()
      await settled()
      expect(naming()).toBe(false)
      el.reach = 3
      await settled()
      expect(naming()).toBe(false)
      rings()[0].click() // the twin: a real choice names
      await settled()
      expect(naming()).toBe(true)
    })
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
