import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AutocompleteSuggestion } from '@/api/client'

// Mock autocompleteWord before importing the component
const mockAutocomplete = vi.fn<(prefix: string, limit?: number) => Promise<AutocompleteSuggestion[]>>()
  .mockResolvedValue([])

vi.mock('@/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/api/client')>('@/api/client')
  return {
    ...actual,
    autocompleteWord: (...args: Parameters<typeof mockAutocomplete>) => mockAutocomplete(...args),
  }
})

// Import after mock setup
import { MfSearchBar } from './mf-search-bar'
import { initStrings, resetStrings } from '@/lib/strings'
import ftl from '../../../strings/v1/ui.en-GB.ftl?raw'

const TEST_SUGGESTIONS: AutocompleteSuggestion[] = [
  { word: 'fire', definition: 'the event of something burning', sense_count: 21, rarity: 'common' },
  { word: 'firearm', definition: 'a portable gun', sense_count: 1, rarity: 'unusual' },
  { word: 'firebrand', definition: 'a piece of wood that has been burned', sense_count: 2, rarity: 'rare' },
]

/** Trigger input event with a value, advance debounce, and wait for Lit update. */
async function typeAndDebounce(el: MfSearchBar, value: string) {
  const input = el.shadowRoot!.querySelector('input')!
  input.value = value
  input.dispatchEvent(new Event('input'))
  vi.advanceTimersByTime(250)
  // Allow microtasks (async autocomplete resolve + Lit update)
  await new Promise(r => queueMicrotask(r))
  await el.updateComplete
}

describe('MfSearchBar', () => {
  let el: MfSearchBar

  beforeEach(async () => {
    vi.useFakeTimers()
    mockAutocomplete.mockReset().mockResolvedValue([])
    el = document.createElement('mf-search-bar') as MfSearchBar
    document.body.appendChild(el)
    await el.updateComplete
  })

  afterEach(() => {
    document.body.removeChild(el)
    vi.useRealTimers()
  })

  it('is defined as a custom element', () => {
    expect(MfSearchBar).toBeDefined()
    expect(customElements.get('mf-search-bar')).toBeDefined()
  })

  it('reflects externally set value into the input', async () => {
    el.value = 'melancholy'
    await el.updateComplete

    const input = el.shadowRoot!.querySelector('input')!
    expect(input.value).toBe('melancholy')
  })

  it('fires mf-search event with trimmed, lowercased word on Enter', async () => {
    const handler = vi.fn()
    el.addEventListener('mf-search', handler)

    const input = el.shadowRoot!.querySelector('input')!
    input.value = '  Melancholy  '
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))

    expect(handler).toHaveBeenCalledOnce()
    expect(handler.mock.calls[0][0].detail.word).toBe('melancholy')
  })

  it('does not fire mf-search for empty input', async () => {
    const handler = vi.fn()
    el.addEventListener('mf-search', handler)

    const input = el.shadowRoot!.querySelector('input')!
    input.value = '   '
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))

    expect(handler).not.toHaveBeenCalled()
  })

  it('stops keydown propagation from input to prevent FlyControls capture', async () => {
    const input = el.shadowRoot!.querySelector('input')!
    const windowHandler = vi.fn()
    window.addEventListener('keydown', windowHandler)

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true, composed: true }))

    expect(windowHandler).not.toHaveBeenCalled()
    window.removeEventListener('keydown', windowHandler)
  })

  it('stops keyup propagation from input to prevent FlyControls capture', async () => {
    const input = el.shadowRoot!.querySelector('input')!
    const windowHandler = vi.fn()
    window.addEventListener('keyup', windowHandler)

    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', bubbles: true, composed: true }))

    expect(windowHandler).not.toHaveBeenCalled()
    window.removeEventListener('keyup', windowHandler)
  })

  it('calls autocompleteWord after debounce instead of emitting mf-search', async () => {
    const searchHandler = vi.fn()
    el.addEventListener('mf-search', searchHandler)
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')

    expect(mockAutocomplete).toHaveBeenCalledWith('fir')
    expect(searchHandler).not.toHaveBeenCalled()
  })

  it('resets debounce timer on subsequent input', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    const input = el.shadowRoot!.querySelector('input')!
    input.value = 'fir'
    input.dispatchEvent(new Event('input'))

    vi.advanceTimersByTime(150)
    expect(mockAutocomplete).not.toHaveBeenCalled()

    input.value = 'fire'
    input.dispatchEvent(new Event('input'))

    vi.advanceTimersByTime(150)
    expect(mockAutocomplete).not.toHaveBeenCalled()

    vi.advanceTimersByTime(100)
    await new Promise(r => queueMicrotask(r))
    expect(mockAutocomplete).toHaveBeenCalledOnce()
    expect(mockAutocomplete).toHaveBeenCalledWith('fire')
  })

  it('Enter bypasses debounce and fires mf-search immediately', async () => {
    const handler = vi.fn()
    el.addEventListener('mf-search', handler)

    const input = el.shadowRoot!.querySelector('input')!
    input.value = 'ephemeral'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))

    expect(handler).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(500)
    expect(handler).toHaveBeenCalledOnce()
  })

  it('does not fire debounced search for short input', async () => {
    const input = el.shadowRoot!.querySelector('input')!
    input.value = 'ab'
    input.dispatchEvent(new Event('input'))

    vi.advanceTimersByTime(500)
    expect(mockAutocomplete).not.toHaveBeenCalled()
  })

  it('Escape clears input and cancels pending debounce', async () => {
    const handler = vi.fn()
    el.addEventListener('mf-search', handler)

    const input = el.shadowRoot!.querySelector('input')!
    input.value = 'ephemeral'
    input.dispatchEvent(new Event('input'))

    vi.advanceTimersByTime(100)
    expect(mockAutocomplete).not.toHaveBeenCalled()

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(input.value).toBe('')
    vi.advanceTimersByTime(500)
    expect(mockAutocomplete).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })

  // --- Dropdown-specific tests ---

  it('renders suggestion dropdown after autocomplete returns results', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')

    const items = el.shadowRoot!.querySelectorAll('.suggestion-item')
    expect(items.length).toBe(3)

    const firstItem = items[0]
    expect(firstItem.querySelector('.suggestion-word')?.textContent).toContain('fire')
    expect(firstItem.querySelector('.suggestion-definition')?.textContent).toContain('the event of something burning')
  })

  it('shows sense count badge when sense_count > 1', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')

    const items = el.shadowRoot!.querySelectorAll('.suggestion-item')
    // "fire" has 21 senses
    const fireBadge = items[0].querySelector('.sense-badge')
    expect(fireBadge?.textContent).toContain('21')

    // "firearm" has 1 sense — no badge
    const firearmBadge = items[1].querySelector('.sense-badge')
    expect(firearmBadge).toBeNull()
  })

  it('shows rarity badge on suggestions', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')

    const items = el.shadowRoot!.querySelectorAll('.suggestion-item')
    const rarityBadge = items[0].querySelector('.rarity-badge')
    expect(rarityBadge?.textContent).toContain('common')
  })

  it('arrow down selects the first suggestion', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')

    const input = el.shadowRoot!.querySelector('input')!
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await el.updateComplete

    const items = el.shadowRoot!.querySelectorAll('.suggestion-item')
    expect(items[0].classList.contains('selected')).toBe(true)
  })

  it('arrow up from first wraps to last', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')

    const input = el.shadowRoot!.querySelector('input')!
    // ArrowDown to select first
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await el.updateComplete
    // ArrowUp wraps to last
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    await el.updateComplete

    const items = el.shadowRoot!.querySelectorAll('.suggestion-item')
    expect(items[2].classList.contains('selected')).toBe(true)
  })

  it('Enter on selected suggestion emits mf-search with that word', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)
    const handler = vi.fn()
    el.addEventListener('mf-search', handler)

    await typeAndDebounce(el, 'fir')

    const input = el.shadowRoot!.querySelector('input')!
    // Select second item (firearm)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))

    expect(handler).toHaveBeenCalledOnce()
    expect(handler.mock.calls[0][0].detail.word).toBe('firearm')
  })

  it('click on suggestion emits mf-search with that word', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)
    const handler = vi.fn()
    el.addEventListener('mf-search', handler)

    await typeAndDebounce(el, 'fir')

    const items = el.shadowRoot!.querySelectorAll('.suggestion-item')
    ;(items[2] as HTMLElement).click()

    expect(handler).toHaveBeenCalledOnce()
    expect(handler.mock.calls[0][0].detail.word).toBe('firebrand')
  })

  it('Escape closes the dropdown', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')
    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(3)

    const input = el.shadowRoot!.querySelector('input')!
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await el.updateComplete

    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(0)
  })

  it('sets aria-activedescendant on input when arrowing through suggestions', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')

    const input = el.shadowRoot!.querySelector('input')!

    // Initially no active descendant
    expect(input.getAttribute('aria-activedescendant')).toBeFalsy()

    // Arrow down to first item
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await el.updateComplete
    expect(input.getAttribute('aria-activedescendant')).toBe('suggestion-0')

    // Arrow down to second item
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await el.updateComplete
    expect(input.getAttribute('aria-activedescendant')).toBe('suggestion-1')

    // Escape clears it
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await el.updateComplete
    expect(input.getAttribute('aria-activedescendant')).toBeFalsy()
  })

  it('assigns id attributes to suggestion list items', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')

    const items = el.shadowRoot!.querySelectorAll('.suggestion-item')
    expect(items[0].id).toBe('suggestion-0')
    expect(items[1].id).toBe('suggestion-1')
    expect(items[2].id).toBe('suggestion-2')
  })

  it('closes dropdown on focusout from the search wrapper', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')
    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(3)

    // Simulate focusout from the wrapper (user clicked outside)
    const wrapper = el.shadowRoot!.querySelector('.search-wrapper')!
    wrapper.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))

    // Allow requestAnimationFrame callback to run
    vi.advanceTimersByTime(20)
    await el.updateComplete

    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(0)
  })

  it('clears dropdown when input drops below 3 chars', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)

    await typeAndDebounce(el, 'fir')
    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(3)

    const input = el.shadowRoot!.querySelector('input')!
    input.value = 'fi'
    input.dispatchEvent(new Event('input'))
    await el.updateComplete

    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(0)
  })

  it('Escape clears input and cancels pending debounce', async () => {
    const handler = vi.fn()
    el.addEventListener('mf-search', handler)

    const input = el.shadowRoot!.querySelector('input')!
    input.value = 'ephemeral'
    input.dispatchEvent(new Event('input'))

    vi.advanceTimersByTime(100)
    expect(handler).not.toHaveBeenCalled()

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(input.value).toBe('')
    vi.advanceTimersByTime(500)
    expect(handler).not.toHaveBeenCalled()
  })

  // --- The reach picker at the end of the row ---

  const picker = () => el.shadowRoot!.querySelector('.search-wrapper mf-reach-picker') as HTMLElement & { reach: number } | null
  const rings = () => [...(picker()?.shadowRoot?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])]

  // Rule: the search box always holds the reach picker, last in its row, showing the reach it is given.
  it('ends its row with the reach picker, showing the reach it is given', async () => {
    const row = el.shadowRoot!.querySelector('.search-wrapper')!
    expect(row.lastElementChild?.tagName).toBe('MF-REACH-PICKER')
    for (const reach of [3, 1] as const) {
      el.reach = reach
      await el.updateComplete
      await (picker() as unknown as { updateComplete: Promise<boolean> }).updateComplete
      expect(picker()!.reach).toBe(reach)
      expect(rings().map(r => r.getAttribute('aria-checked'))).toEqual([1, 2, 3].map(n => String(n === reach)))
    }
  })

  // Rule: a ring chosen in the search box asks its owner, outside the search box, for that reach.
  it('lets a ring chosen in the row ask for its reach outside the search box', async () => {
    el.reach = 2
    await el.updateComplete
    await (picker() as unknown as { updateComplete: Promise<boolean> }).updateComplete
    const got: number[] = []
    const hear = (e: Event) => got.push((e as CustomEvent<{ reach: number }>).detail.reach)
    document.addEventListener('mf-reach-change', hear)
    try {
      rings()[0].click()
      expect(got).toEqual([1])
    } finally {
      document.removeEventListener('mf-reach-change', hear)
    }
  })

  // Rule: the suggestions belong to the typing; focus moving to the rings closes them.
  it('closes the suggestions when focus moves to the reach picker', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)
    await typeAndDebounce(el, 'fir')
    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(3)
    const input = el.shadowRoot!.querySelector('input')!
    input.focus()
    rings()[1].focus()
    expect(el.shadowRoot!.activeElement).toBe(picker()) // reached the state: focus is on a ring
    vi.advanceTimersByTime(20)
    await el.updateComplete
    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(0)
  })

  // Rule: the rings show the strings file's words once it loads, though they
  // drew themselves before it did. The app passes the bar its own words then.
  it("draws the rings' words again when the app passes the words of the loaded strings file", async () => {
    resetStrings()
    expect(rings()[0].getAttribute('aria-label')).toBe('reach-close') // before: the id
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve(ftl) }))
    try {
      await initStrings()
      el.searchLabel = 'Search the thesaurus'
      await el.updateComplete
      await (picker() as unknown as { updateComplete: Promise<boolean> }).updateComplete
      expect(rings().map(r => r.getAttribute('aria-label'))).toEqual(['Close words', 'Their neighbours', 'One step further'])
    } finally {
      vi.unstubAllGlobals()
      resetStrings()
    }
  })

  it('keeps the suggestions while focus stays in the input', async () => {
    mockAutocomplete.mockResolvedValue(TEST_SUGGESTIONS)
    await typeAndDebounce(el, 'fir')
    const input = el.shadowRoot!.querySelector('input')!
    input.focus()
    el.shadowRoot!.querySelector('.search-wrapper')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    vi.advanceTimersByTime(20)
    await el.updateComplete
    expect(el.shadowRoot!.querySelectorAll('.suggestion-item').length).toBe(3)
  })
})
