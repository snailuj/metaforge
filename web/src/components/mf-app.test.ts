import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { FluentBundle, FluentResource } from '@fluent/bundle'
import ftl from '../../../strings/v1/ui.en-GB.ftl?raw'
import type { LookupResult } from '@/types/api'

// Mock the API client module
// lookupWords answers through lookupWord unless a test sets its own, so a test
// that stubs one word at a time still serves the nearby words fetched together.
vi.mock('@/api/client', async () => {
  const { lookupsFrom } = await import('@/fixtures/lookups-from')
  const lookupWord = vi.fn()
  return {
    lookupWord,
    lookupWords: vi.fn(lookupsFrom(w => lookupWord(w))),
    MAX_LOOKUP_WORDS: 30, // small, so a search's 79 words (the graph shows 80) fill several requests
    fetchForest: vi.fn(),
    fetchSavedForests: vi.fn(),
    streamForest: vi.fn(),
    ApiError: class ApiError extends Error {
      status: number
      constructor(message: string, status: number) {
        super(message)
        this.name = 'ApiError'
        this.status = status
      }
    },
    ForestError: class ForestError extends Error {
      constructor(public kind: string, public status: number, public retryAfterSeconds: number | null = null, public alternatives: unknown = null) {
        super(kind)
        this.name = 'ForestError'
      }
    },
  }
})

// Timers are no-ops unless the timing flag is on; record what would be timed.
const timerStops: Array<{ label: string; details: unknown }> = []
vi.mock('@/lib/timing', () => ({
  startTimer: (label: string) => (details?: unknown) => { timerStops.push({ label, details }) },
}))

// The graph's module: a stub element stands in, so these tests need no layout,
// canvas or physics module.
vi.mock('./mf-force-graph', () => {
  class StubGraph extends HTMLElement {
    focused: string[] = []
    updateComplete = Promise.resolve(true)
    // An accessor on the prototype, as a Lit property has, for tests that watch updates.
    private held: unknown
    get graphData() { return this.held }
    set graphData(v: unknown) { this.held = v }
    focusNode(id: string) { this.focused.push(id); return true }
    framed: string[][] = []
    frameWords(ids: string[]) { this.framed.push([...ids]); return ids.length > 1 }
    // Set by the app as properties; tests read them back.
    homeCandidateId: string | null = null
    loadingIds: ReadonlySet<string> = new Set()
    pickerReach: number | null = null
  }
  if (!customElements.get('mf-force-graph')) customElements.define('mf-force-graph', StubGraph)
  return { MfForceGraph: StubGraph }
})

// Mock the strings module
vi.mock('@/lib/strings', () => ({
  onStringsLoaded: () => () => {},
  initStrings: vi.fn().mockResolvedValue(undefined),
  getString: vi.fn((id: string, args?: Record<string, string | number>) => {
    if (id === 'results-word-not-found' && args?.word) return `Not found: ${args.word}`
    if (id === 'error-generic') return 'Something went wrong'
    return id
  }),
}))

import { MfApp } from './mf-app'
import { parseWordList, wordForDay } from '@/lib/word-of-the-day'
import wordListText from '@/lib/word-of-the-day.txt?raw'
import { lookupsFrom } from '@/fixtures/lookups-from'
import { lookupWord, lookupWords, MAX_LOOKUP_WORDS, fetchForest, fetchSavedForests, streamForest, type ForestStreamEvent } from '@/api/client'
import type { ForestResponse } from '@/types/api'
import type { GraphData } from '@/graph/types'
import patienceFixture from '@/fixtures/forest-patience.json'
import { pathKey, pathTarget } from '@/graph/forest'
import { installFakeHistory } from './testing/fake-history'
const key = (id: string) => pathKey((patienceFixture as ForestResponse).endpoints.find(e => e.id === id)!)
const pt = (id: string) => pathTarget((patienceFixture as ForestResponse).endpoints.find(e => e.id === id)!)

const mockResult: LookupResult = {
  word: 'fire',
  senses: [{
    synset_id: '1',
    pos: 'noun',
    definition: 'combustion',
    synonyms: [
      { word: 'blaze', synset_id: '1' },
      { word: 'flame', synset_id: '1' },
    ],
    relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
  }],
}

const blazeLookup: LookupResult = {
  word: 'blaze',
  senses: [{
    synset_id: '1',
    pos: 'noun',
    definition: 'a strong flame',
    synonyms: [{ word: 'inferno', synset_id: '10' }],
    relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
  }],
}

/** Each word looks up its own result; an unlisted word has no relations. */
function useLookups(dict: Record<string, LookupResult>): void {
  vi.mocked(lookupWord).mockImplementation(async (w: string) => dict[w] ?? { word: w, senses: [] })
}

const infernoLookup: LookupResult = {
  word: 'inferno',
  senses: [{
    synset_id: '10', pos: 'noun', definition: 'a large fire',
    synonyms: [{ word: 'holocaust', synset_id: '11' }],
    relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
  }],
}

// Each test starts with lookupWords answering through lookupWord again.
beforeEach(() => { vi.mocked(lookupWords).mockReset() })

async function settle(el: MfApp): Promise<void> {
  await new Promise(r => setTimeout(r, 0))
  await el.updateComplete
}

async function search(el: MfApp, word: string): Promise<void> {
  el.shadowRoot!.querySelector('mf-search-bar')?.dispatchEvent(new CustomEvent('mf-search', {
    detail: { word }, bubbles: true, composed: true,
  }))
  await settle(el)
}

/** Single-click a graph node; its lookup comes from the test's useLookups. */
async function select(el: MfApp, id: string): Promise<void> {
  const node = (el as any).graphData.nodes.find((n: any) => n.id === id) ?? { id, word: id, relationType: 'synonym', val: 1, order: 1 }
  el.shadowRoot!.querySelector('mf-force-graph')?.dispatchEvent(new CustomEvent('mf-node-select', {
    detail: node, bubbles: true, composed: true,
  }))
  await settle(el)
}

describe('MfApp', () => {
  let el: MfApp

  beforeEach(async () => {
    window.location.hash = ''
    el = new MfApp()
    document.body.appendChild(el)
    await el.updateComplete
    // Wait for connectedCallback async work (initStrings)
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
  })

  afterEach(() => {
    document.body.removeChild(el)
    vi.restoreAllMocks()
    window.location.hash = ''
  })

  it('is defined as a custom element', () => {
    expect(MfApp).toBeDefined()
  })

  it('starts in idle state', () => {
    const status = el.shadowRoot!.querySelector('.status-message')
    expect(status).not.toBeNull()
    expect(status?.textContent).toContain('status-idle')
  })

  describe('word of the day', () => {
    const offer = () => el.shadowRoot!.querySelector('mf-word-offer')

    it('offers the day\'s word from the list under the idle prompt', () => {
      const today = wordForDay(parseWordList(wordListText), new Date())
      expect(today).not.toBeNull()
      expect(offer()).not.toBeNull()
      expect(offer()!.word).toBe(today)
    })

    it('goes away once the visitor starts typing', async () => {
      expect(offer()).not.toBeNull()
      el.shadowRoot!.querySelector('mf-search-bar')!.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      await el.updateComplete
      expect(offer()).toBeNull()
    })

    it('is gone once a word is on screen', async () => {
      useLookups({ fire: mockResult })
      expect(offer()).not.toBeNull()
      await search(el, 'fire')
      expect(offer()).toBeNull()
    })

    it('its link looks the word up', async () => {
      useLookups({ ember: { word: 'ember', senses: [] } })
      window.location.hash = '#/word/ember'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
      await settle(el)
      expect(vi.mocked(lookupWord)).toHaveBeenCalledWith('ember')
    })
  })

  // Rule: the page offers the source repository in a new tab, opened without an opener.
  it('links to the source on GitHub in a new tab', async () => {
    const link = () => el.shadowRoot!.querySelector<HTMLAnchorElement>('a.source-link')
    expect(link()!.href).toBe('https://github.com/snailuj/metaforge')
    expect(link()!.target).toBe('_blank')
    expect(link()!.rel.split(' ').sort()).toEqual(['noopener', 'noreferrer'])
    // GitHub's mark, unmodified and hidden from assistive tech; the name says where it goes.
    const mark = link()!.querySelector('svg')!
    expect(mark.getAttribute('aria-hidden')).toBe('true')
    expect(mark.querySelector('path')!.getAttribute('d')).toMatch(/^M8 0c4\.42 0 8 3\.58 8 8/)
    expect(link()!.getAttribute('aria-label')).toBe('source-link source-link-new-tab')
    expect(link()!.textContent!.trim()).toBe('')
  })

  // Rule: the page never contacts the grading sidecar and offers no grade mode,
  // whatever the host or the stored mode.
  it('makes no grading request and shows no grade toggle', async () => {
    document.body.removeChild(el)
    localStorage.setItem('mf-mode', 'grade')
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response)
    el = new MfApp()
    document.body.appendChild(el)
    await settle(el)
    localStorage.removeItem('mf-mode')
    expect(fetched.mock.calls.filter(([url]) => String(url).includes('/api/grading'))).toEqual([])
    expect(el.shadowRoot!.querySelector('[data-testid="grade-toggle"]')).toBeNull()
    expect(el.shadowRoot!.querySelector('mf-search-bar')).not.toBeNull()
  })

  // Rule: on a phone the bottom-corner controls sit above the forest sheet, however tall it is;
  // on a desktop the forest panel is top right and reserves nothing.
  it('publishes the forest sheet height for the bottom corners on a phone only', async () => {
    vi.mocked(lookupWord).mockResolvedValue(mockResult)
    vi.mocked(streamForest).mockImplementation(() => new Promise(() => {}))
    await search(el, 'fire')
    const sheet = el.shadowRoot!.querySelector('mf-forest-panel')!
    sheet.getBoundingClientRect = () => ({ height: 120 }) as DOMRect
    ;(el as any).viewportWidth = 375
    await el.updateComplete
    ;(el as any).syncForestSheetHeight()
    expect(el.style.getPropertyValue('--forest-sheet-height')).toBe('120px')
    ;(el as any).viewportWidth = 1200
    await el.updateComplete
    ;(el as any).syncForestSheetHeight()
    expect(el.style.getPropertyValue('--forest-sheet-height')).toBe('0px')
  })

  // Rule: the bottom-corner controls follow the sheet on every frame of a drag,
  // but the graph re-frames to it once, when it settles.
  it('re-frames the graph to the forest sheet once it settles, not while it is dragged', async () => {
    vi.mocked(lookupWord).mockResolvedValue(mockResult)
    vi.mocked(streamForest).mockImplementation(() => new Promise(() => {}))
    await search(el, 'fire')
    const sheet = el.shadowRoot!.querySelector('mf-forest-panel')!
    let height = 120
    sheet.getBoundingClientRect = () => ({ height }) as DOMRect
    ;(el as any).viewportWidth = 375
    await el.updateComplete
    ;(el as any).syncForestSheetHeight()
    expect((el as any).graphCover.bottom).toBe(120)
    sheet.setAttribute('dragging', '')
    height = 300
    ;(el as any).syncForestSheetHeight()
    expect(el.style.getPropertyValue('--forest-sheet-height')).toBe('300px')
    expect((el as any).graphCover.bottom).toBe(120)
    sheet.removeAttribute('dragging')
    height = 56
    sheet.dispatchEvent(new CustomEvent('mf-forest-sheet-settle', { bubbles: true, composed: true }))
    expect(el.style.getPropertyValue('--forest-sheet-height')).toBe('56px')
    expect((el as any).graphCover.bottom).toBe(56)
  })

  it('transitions to ready state on successful lookup', async () => {
    vi.mocked(lookupWord).mockResolvedValue(mockResult)

    const searchBar = el.shadowRoot!.querySelector('mf-search-bar')
    searchBar?.dispatchEvent(new CustomEvent('mf-search', {
      detail: { word: 'fire' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 100))
    await el.updateComplete

    // In ready state, status-message should not be visible
    const status = el.shadowRoot!.querySelector('.status-message')
    expect(status).toBeNull()
  })

  it('transitions to error state on 404', async () => {
    const { ApiError } = await import('@/api/client')
    vi.mocked(lookupWord).mockRejectedValueOnce(new ApiError('not found', 404))

    const searchBar = el.shadowRoot!.querySelector('mf-search-bar')
    searchBar?.dispatchEvent(new CustomEvent('mf-search', {
      detail: { word: 'xyznoword' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 50))
    await el.updateComplete

    const error = el.shadowRoot!.querySelector('.error-message')
    expect(error).not.toBeNull()
    expect(error?.textContent).toContain('Not found')
  })

  it('renders three rarity filter toggles when in ready state', async () => {
    ;(el as any).appState = 'ready'
    ;(el as any).result = { word: 'test', senses: [], rarity: 'common' }
    ;(el as any).graphData = { nodes: [{ id: 'test', word: 'test', relationType: 'central', val: 8, rarity: 'common' }], links: [] }
    await el.updateComplete

    const toggles = el.shadowRoot!.querySelectorAll('.rarity-toggle')
    expect(toggles.length).toBe(3)
  })

  it('all rarity filter toggles default to checked', async () => {
    ;(el as any).appState = 'ready'
    ;(el as any).result = { word: 'test', senses: [], rarity: 'common' }
    ;(el as any).graphData = { nodes: [{ id: 'test', word: 'test', relationType: 'central', val: 8 }], links: [] }
    await el.updateComplete

    const checkboxes = el.shadowRoot!.querySelectorAll<HTMLInputElement>('.rarity-toggle input[type="checkbox"]')
    expect(checkboxes.length).toBe(3)
    for (const cb of checkboxes) {
      expect(cb.checked).toBe(true)
    }
  })

  it('handles mf-node-navigate by looking up the word', async () => {
    vi.mocked(lookupWord).mockResolvedValue(mockResult)

    const graph = el.shadowRoot!.querySelector('mf-force-graph')
    graph?.dispatchEvent(new CustomEvent('mf-node-navigate', {
      detail: { word: 'navigate-test' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 100))
    await el.updateComplete

    expect(lookupWord).toHaveBeenCalledWith('navigate-test')
  })

  it('handles mf-word-navigate by looking up the word', async () => {
    vi.mocked(lookupWord).mockResolvedValue(mockResult)

    const resultsPanel = el.shadowRoot!.querySelector('mf-results-panel')
    resultsPanel?.dispatchEvent(new CustomEvent('mf-word-navigate', {
      detail: { word: 'panel-word' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 100))
    await el.updateComplete

    expect(lookupWord).toHaveBeenCalledWith('panel-word')
  })

  it('shows toast on mf-word-copy event', async () => {
    const resultsPanel = el.shadowRoot!.querySelector('mf-results-panel')
    resultsPanel?.dispatchEvent(new CustomEvent('mf-word-copy', {
      detail: { word: 'copied-word' },
      bubbles: true,
      composed: true,
    }))

    await el.updateComplete

    const toast = el.shadowRoot!.querySelector('mf-toast')
    expect(toast).not.toBeNull()
  })

  it('does not double-lookup when hash matches current word', async () => {
    vi.mocked(lookupWord).mockResolvedValue(mockResult)

    // Perform initial lookup
    const searchBar = el.shadowRoot!.querySelector('mf-search-bar')
    searchBar?.dispatchEvent(new CustomEvent('mf-search', {
      detail: { word: 'fire' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 100))
    await el.updateComplete

    // lookupWord called once for the search, plus once from hashchange = 2 calls
    // (without fix; with fix it should be exactly 1)
    const callsBefore = vi.mocked(lookupWord).mock.calls.length
    vi.mocked(lookupWord).mockClear()

    // Manually fire hashchange with the same word already looked up
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await new Promise(r => setTimeout(r, 100))

    // Should NOT have called lookupWord again — word hasn't changed
    expect(vi.mocked(lookupWord)).not.toHaveBeenCalled()
  })

  it('shows generic error for non-404 failures', async () => {
    vi.mocked(lookupWord).mockRejectedValueOnce(new Error('network error'))

    const searchBar = el.shadowRoot!.querySelector('mf-search-bar')
    searchBar?.dispatchEvent(new CustomEvent('mf-search', {
      detail: { word: 'fail-word' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 50))
    await el.updateComplete

    const error = el.shadowRoot!.querySelector('.error-message')
    expect(error).not.toBeNull()
    expect(error?.textContent).toContain('Something went wrong')
  })

  it('discards stale response when a newer lookup overtakes it', async () => {
    const slowResult: LookupResult = {
      word: 'slow',
      senses: [{
        synset_id: '1',
        pos: 'adjective',
        definition: 'not fast',
        synonyms: [],
        relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
      }],
    }
    const fastResult: LookupResult = {
      word: 'fast',
      senses: [{
        synset_id: '2',
        pos: 'adjective',
        definition: 'moving quickly',
        synonyms: [],
        relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
      }],
    }

    // First lookup resolves slowly, second resolves immediately
    let resolveFirst!: (v: LookupResult) => void
    const firstPromise = new Promise<LookupResult>(r => { resolveFirst = r })
    vi.mocked(lookupWord)
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce(fastResult)

    // Call doLookup directly to avoid event propagation issues
    ;(el as any).doLookup('slow')
    // Immediately start second lookup (before first resolves)
    ;(el as any).doLookup('fast')

    // Let the fast result resolve and all hashchange events settle
    await new Promise(r => setTimeout(r, 100))
    await el.updateComplete

    // Now the slow result resolves after the fast one
    resolveFirst(slowResult)
    await new Promise(r => setTimeout(r, 100))
    await el.updateComplete

    // The staleness guard should discard the slow result.
    // The app should show the FAST result (latest request).
    expect((el as any).result.word).toBe('fast')
    expect((el as any).appState).toBe('ready')
  })

  describe('rarity filter', () => {
    it('passes hiddenRarities to mf-force-graph', async () => {
      await el.updateComplete
      const graph = el.shadowRoot!.querySelector('mf-force-graph')!
      // By default all toggles are on, so hiddenRarities should be empty
      expect((graph as unknown as { hiddenRarities: Set<string> }).hiddenRarities.size).toBe(0)
    })

    it('adds rarity to hiddenRarities when toggle is unchecked', async () => {
      // Access internal state to toggle off 'rare'
      ;(el as unknown as { showRare: boolean }).showRare = false
      await el.updateComplete

      const graph = el.shadowRoot!.querySelector('mf-force-graph')!
      const hidden = (graph as unknown as { hiddenRarities: Set<string> }).hiddenRarities
      expect(hidden.has('rare')).toBe(true)
      expect(hidden.has('common')).toBe(false)
      expect(hidden.has('unusual')).toBe(false)
    })

    it('includes multiple rarities when multiple toggles are off', async () => {
      ;(el as unknown as { showCommon: boolean }).showCommon = false
      ;(el as unknown as { showRare: boolean }).showRare = false
      await el.updateComplete

      const graph = el.shadowRoot!.querySelector('mf-force-graph')!
      const hidden = (graph as unknown as { hiddenRarities: Set<string> }).hiddenRarities
      expect(hidden.has('common')).toBe(true)
      expect(hidden.has('rare')).toBe(true)
      expect(hidden.has('unusual')).toBe(false)
    })
  })

  it('handles mf-node-navigate by looking up the word', async () => {
    vi.mocked(lookupWord).mockResolvedValue(mockResult)

    const graph = el.shadowRoot!.querySelector('mf-force-graph')
    graph?.dispatchEvent(new CustomEvent('mf-node-navigate', {
      detail: { word: 'navigate-test' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 100))
    await el.updateComplete

    expect(lookupWord).toHaveBeenCalledWith('navigate-test')
  })

  it('handles mf-word-navigate by looking up the word', async () => {
    vi.mocked(lookupWord).mockResolvedValue(mockResult)

    const resultsPanel = el.shadowRoot!.querySelector('mf-results-panel')
    resultsPanel?.dispatchEvent(new CustomEvent('mf-word-navigate', {
      detail: { word: 'panel-word' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 100))
    await el.updateComplete

    expect(lookupWord).toHaveBeenCalledWith('panel-word')
  })

  it('shows toast on mf-word-copy event', async () => {
    const resultsPanel = el.shadowRoot!.querySelector('mf-results-panel')
    resultsPanel?.dispatchEvent(new CustomEvent('mf-word-copy', {
      detail: { word: 'copied-word' },
      bubbles: true,
      composed: true,
    }))

    await el.updateComplete

    const toast = el.shadowRoot!.querySelector('mf-toast')
    expect(toast).not.toBeNull()
  })

  it('shows generic error for non-404 failures', async () => {
    vi.mocked(lookupWord).mockRejectedValueOnce(new Error('network error'))

    const searchBar = el.shadowRoot!.querySelector('mf-search-bar')
    searchBar?.dispatchEvent(new CustomEvent('mf-search', {
      detail: { word: 'fail-word' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 50))
    await el.updateComplete

    const error = el.shadowRoot!.querySelector('.error-message')
    expect(error).not.toBeNull()
    expect(error?.textContent).toContain('Something went wrong')
  })

  describe('second-order linkages', () => {
    it('adds cross-links between co-synonyms after lookup', async () => {
      vi.mocked(lookupWord).mockResolvedValue(mockResult)

      const searchBar = el.shadowRoot!.querySelector('mf-search-bar')
      searchBar?.dispatchEvent(new CustomEvent('mf-search', {
        detail: { word: 'fire' },
        bubbles: true,
        composed: true,
      }))

      await new Promise(r => setTimeout(r, 100))
      await el.updateComplete

      // "blaze" and "flame" share synset '1' — should have a cross-link
      const graphData = (el as any).graphData
      const crossLink = graphData.links.find(
        (l: any) =>
          (l.source === 'blaze' && l.target === 'flame') ||
          (l.source === 'flame' && l.target === 'blaze'),
      )
      expect(crossLink).toBeDefined()
    })

    it('fetches second-order data on mf-node-select', async () => {
      vi.mocked(lookupWord).mockResolvedValue(mockResult)

      // Initial lookup
      const searchBar = el.shadowRoot!.querySelector('mf-search-bar')
      searchBar?.dispatchEvent(new CustomEvent('mf-search', {
        detail: { word: 'fire' },
        bubbles: true,
        composed: true,
      }))
      await new Promise(r => setTimeout(r, 100))
      await el.updateComplete

      // Now select a node
      vi.mocked(lookupWord).mockResolvedValue(blazeLookup)
      const graph = el.shadowRoot!.querySelector('mf-force-graph')
      graph?.dispatchEvent(new CustomEvent('mf-node-select', {
        detail: { id: 'blaze', word: 'blaze', relationType: 'synonym', val: 4 },
        bubbles: true,
        composed: true,
      }))

      await new Promise(r => setTimeout(r, 100))
      await el.updateComplete

      expect(lookupWord).toHaveBeenCalledWith('blaze')
    })

    it('expands a node on select, solid and one level down', async () => {
      useLookups({ fire: mockResult, blaze: blazeLookup })
      await search(el, 'fire')
      await select(el, 'blaze')

      const inferno = (el as any).graphData.nodes.find((n: any) => n.word === 'inferno')
      expect(inferno).toMatchObject({ order: 2 })
      expect(inferno.ghost).toBeFalsy()
      expect((el as any).expanded.has('blaze')).toBe(true)
    })

    it('keeps earlier expansions when expanding another node', async () => {
      const flameLookup: LookupResult = {
        word: 'flame',
        senses: [{
          synset_id: '1', pos: 'noun', definition: 'fire',
          synonyms: [{ word: 'spark', synset_id: '20' }],
          relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
        }],
      }
      useLookups({ fire: mockResult, blaze: blazeLookup, flame: flameLookup })
      await search(el, 'fire')
      await select(el, 'blaze')
      await select(el, 'flame')

      const graphData = (el as any).graphData
      // Both expansions stay on the graph, and the source does not move.
      expect((el as any).expanded.has('blaze') && (el as any).expanded.has('flame')).toBe(true)
      expect(graphData.nodes.find((n: any) => n.word === 'inferno')).toBeDefined()
      expect(graphData.nodes.find((n: any) => n.word === 'spark')).toBeDefined()
      expect(graphData.nodes.find((n: any) => n.relationType === 'central').id).toBe('fire')
      expect((el as any).currentWord).toBe('fire')
    })

    it('expands a second-order node in turn, one level deeper', async () => {
      useLookups({ fire: mockResult, blaze: blazeLookup, inferno: infernoLookup })
      await search(el, 'fire')
      await select(el, 'blaze')
      await select(el, 'inferno')

      const graphData = (el as any).graphData
      expect(graphData.nodes.find((n: any) => n.word === 'holocaust')?.order).toBe(3)
      expect(graphData.nodes.find((n: any) => n.word === 'inferno')).toBeDefined()
      expect((el as any).currentWord).toBe('fire')
    })

    it('does not refetch a node that is already expanded', async () => {
      useLookups({ fire: mockResult, blaze: blazeLookup })
      await search(el, 'fire')
      await select(el, 'blaze')
      vi.mocked(lookupWord).mockClear()

      await select(el, 'blaze')
      expect(lookupWord).not.toHaveBeenCalled()
    })

    it('logs a warning when second-order lookup fails', async () => {
      const networkError = new Error('network timeout')
      vi.mocked(lookupWord).mockImplementation(async (w: string) => {
        if (w === 'blaze') throw networkError
        return w === 'fire' ? mockResult : { word: w, senses: [] }
      })
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await search(el, 'fire')
      await select(el, 'blaze')

      const call = warnSpy.mock.calls.find(c => String(c[0]).includes('second-order'))
      expect(call).toBeDefined()
      // Should include contextual fields: node id/word and the error
      expect(call).toEqual(
        expect.arrayContaining([expect.objectContaining({ nodeId: 'blaze', word: 'blaze' })]),
      )
      expect(call).toEqual(expect.arrayContaining([networkError]))

      warnSpy.mockRestore()
    })

    it('invalidates in-flight select when a new doLookup starts', async () => {
      const newResult: LookupResult = {
        word: 'water',
        senses: [{
          synset_id: '100', pos: 'noun', definition: 'H2O',
          synonyms: [{ word: 'aqua', synset_id: '100' }],
          relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
        }],
      }
      // blaze's lookup (its glimpse, then the select) hangs until released.
      let resolveBlaze!: (v: LookupResult) => void
      const blazePending = new Promise<LookupResult>(r => { resolveBlaze = r })
      vi.mocked(lookupWord).mockImplementation(async (w: string) =>
        w === 'blaze' ? blazePending : w === 'water' ? newResult : w === 'fire' ? mockResult : { word: w, senses: [] })
      await search(el, 'fire')
      await select(el, 'blaze')

      // Before the select resolves, start a new central lookup
      ;(el as any).doLookup('water')
      await settle(el)

      resolveBlaze(blazeLookup)
      await settle(el)

      // The stale select should NOT have merged "inferno" into the graph
      const graphData = (el as any).graphData
      expect(graphData.nodes.find((n: any) => n.word === 'inferno')).toBeUndefined()
      expect(graphData.nodes.find((n: any) => n.word === 'aqua')).toBeDefined()
    })

    it('does not fetch second-order for the central node', async () => {
      vi.mocked(lookupWord).mockResolvedValue(mockResult)

      const searchBar = el.shadowRoot!.querySelector('mf-search-bar')
      searchBar?.dispatchEvent(new CustomEvent('mf-search', {
        detail: { word: 'fire' },
        bubbles: true,
        composed: true,
      }))
      await new Promise(r => setTimeout(r, 100))
      await el.updateComplete

      vi.mocked(lookupWord).mockClear()

      // Select the central node
      const graph = el.shadowRoot!.querySelector('mf-force-graph')
      graph?.dispatchEvent(new CustomEvent('mf-node-select', {
        detail: { id: 'fire', word: 'fire', relationType: 'central', val: 8 },
        bubbles: true,
        composed: true,
      }))
      await new Promise(r => setTimeout(r, 100))
      await el.updateComplete

      // Should NOT trigger a lookup for the central word
      expect(lookupWord).not.toHaveBeenCalled()
    })
  })
})

describe('MfApp re-centre and navigation history', () => {
  let el: MfApp
  let fakeHistory: ReturnType<typeof installFakeHistory>

  const flameLookup: LookupResult = {
    word: 'flame',
    senses: [{
      synset_id: '1', pos: 'noun', definition: 'fire',
      synonyms: [{ word: 'spark', synset_id: '20' }],
      relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
    }],
  }

  const central = () => (el as any).graphData.nodes.find((n: any) => n.relationType === 'central')?.id
  const nodeIds = () => (el as any).graphData.nodes.map((n: any) => n.id).sort()
  const graphStub = () => el.shadowRoot!.querySelector('mf-force-graph') as unknown as HTMLElement & { homeCandidateId: string | null; loadingIds: ReadonlySet<string>; framed: string[][] }
  /** The word the graph offers the home button for, or null: what the Build around button once showed. */
  const recentreButton = () => graphStub().homeCandidateId
  const undoToast = () => el.shadowRoot!.querySelector('mf-undo-toast') as any

  /** Press the home button beside the offered word. */
  async function recentre(): Promise<void> {
    graphStub().dispatchEvent(new CustomEvent('mf-node-home', { detail: { id: recentreButton()! }, bubbles: true, composed: true }))
    await settle(el)
    await settle(el)
  }

  async function navigate(id: string, result: LookupResult): Promise<void> {
    vi.mocked(lookupWord).mockResolvedValueOnce(result)
    el.shadowRoot!.querySelector('mf-force-graph')?.dispatchEvent(new CustomEvent('mf-node-navigate', {
      detail: { id, word: id }, bubbles: true, composed: true,
    }))
    await settle(el)
    await settle(el)
  }

  beforeEach(async () => {
    history.replaceState(null, '', '#')
    fakeHistory = installFakeHistory()
    el = new MfApp()
    document.body.appendChild(el)
    await settle(el)
    // blaze has more synonyms than a glimpse shows, so b9 marks its expansion.
    const blazeWide: LookupResult = {
      ...blazeLookup,
      senses: [{ ...blazeLookup.senses[0], synonyms: ['inferno', ...Array.from({ length: 8 }, (_, i) => `b${i + 2}`)].map(word => ({ word, synset_id: `${word}-s` })) }],
    }
    useLookups({ fire: mockResult, blaze: blazeWide, flame: flameLookup, inferno: infernoLookup })
    await search(el, 'fire')
  })

  afterEach(() => {
    document.body.removeChild(el)
    fakeHistory.restore()
    vi.restoreAllMocks()
    history.replaceState(null, '', '#')
  })

  it('offers Re-Centre only once a non-source node has been clicked', async () => {
    expect(recentreButton()).toBeNull()
    await select(el, 'blaze')
    expect(recentreButton()).not.toBeNull()
  })

  it('a click on the source withdraws the offer', async () => {
    await select(el, 'blaze')
    await select(el, 'fire')
    expect(recentreButton()).toBeNull()
  })

  it('re-centres on the last-clicked node, keeping every expanded node', async () => {
    await select(el, 'blaze')
    const before = nodeIds()
    vi.mocked(lookupWord).mockClear()

    await recentre()

    expect(central()).toBe('blaze')
    expect(nodeIds()).toEqual(before)
    expect(lookupWord).not.toHaveBeenCalled() // blaze's lookup is reused
    expect((el.shadowRoot!.querySelector('mf-results-panel') as any).result.word).toBe('blaze')
    expect((el.shadowRoot!.querySelector('mf-search-bar') as any).value).toBe('blaze')
    expect(location.hash).toBe('#/word/blaze?from=fire&open=blaze') // the link names the first word and what was opened
    expect(recentreButton()).toBeNull() // the target is now the source
  })

  it('re-centres on an already-expanded node clicked again', async () => {
    await select(el, 'blaze')
    await select(el, 'flame')
    await select(el, 'blaze')
    await recentre()
    expect(central()).toBe('blaze')
    expect(nodeIds()).toContain('spark')
  })

  it('flies the camera to the new source', async () => {
    await select(el, 'blaze')
    const graph = el.shadowRoot!.querySelector('mf-force-graph') as any
    const focus = vi.spyOn(graph, 'focusNode').mockReturnValue(true)
    await recentre()
    expect(focus).toHaveBeenCalledWith('blaze')
  })

  it('a start-over flies the camera to the new source too', async () => {
    const graph = el.shadowRoot!.querySelector('mf-force-graph') as any
    const focus = vi.spyOn(graph, 'focusNode').mockReturnValue(true)
    await navigate('flame', flameLookup)
    expect(focus).toHaveBeenCalledWith('flame')
  })

  it('keeps the forest of the original word', async () => {
    await select(el, 'blaze')
    await recentre()
    expect((el as any).forestState.word).toBe('fire')
  })

  it('expansion carries on outward from the new source', async () => {
    await select(el, 'blaze')
    await recentre()
    await select(el, 'inferno')
    expect((el as any).graphData.nodes.find((n: any) => n.id === 'holocaust')?.order).toBe(2)
    expect(central()).toBe('blaze')
  })

  it('offers Undo after a re-centre, and Undo goes Back to the previous source', async () => {
    await select(el, 'blaze')
    const before = nodeIds()
    const show = vi.spyOn(undoToast(), 'show')
    await recentre()
    expect(show).toHaveBeenCalledWith('undo-recentred', expect.any(Number))

    vi.mocked(lookupWord).mockClear()
    undoToast().dispatchEvent(new CustomEvent('mf-undo', { bubbles: true, composed: true }))
    await settle(el)

    expect(history.back).toHaveBeenCalledOnce()
    expect(central()).toBe('fire')
    expect(nodeIds()).toEqual(before)
    expect((el as any).currentWord).toBe('fire')
    expect(location.hash).toBe('#/word/fire?open=blaze') // the restored view had blaze open
    expect(lookupWord).not.toHaveBeenCalled() // restored, not refetched
  })

  it('the toast gives the slot back to Re-Centre when another node is clicked', async () => {
    await select(el, 'blaze')
    await recentre()
    const hide = vi.spyOn(undoToast(), 'hide')
    await select(el, 'inferno')
    expect(hide).toHaveBeenCalled()
    expect(recentreButton()).not.toBeNull()
  })

  it('places the toast in the slot under the filters, and no Build around button is left up there', () => {
    const css = (MfApp.styles as { cssText: string }).cssText
    const slot = /mf-undo-toast\s*\{[^}]*top:\s*var\(--recentre-slot-top\)/
    expect(css).toMatch(slot)
    expect(el.shadowRoot!.querySelector('.recentre')).toBeNull()
  })

  it('shows the loading ring at a word while it is being opened, and clears it after', async () => {
    let finish: (r: LookupResult) => void = () => {}
    vi.mocked(lookupWord).mockImplementationOnce(() => new Promise<LookupResult>(resolve => { finish = resolve }))
    // inferno has not been glimpsed, so opening it has to fetch.
    const opening = select(el, 'inferno')
    await el.updateComplete
    expect([...graphStub().loadingIds]).toEqual(['inferno'])
    finish(infernoLookup)
    await opening
    await settle(el)
    expect([...graphStub().loadingIds]).toEqual([])
  })

  it('clears the loading ring when opening a word fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(lookupWord).mockImplementationOnce(() => Promise.reject(new Error('offline')))
    await select(el, 'inferno')
    await settle(el)
    expect([...graphStub().loadingIds]).toEqual([])
    expect(graphStub().framed).toEqual([])
  })

  it('flies the camera to the words a click loaded, the clicked word first', async () => {
    // Before the click blaze shows two of its words in full (its glimpse) and five faintly; b9 is not there at all.
    const solidBefore = new Set((el as any).graphData.nodes.filter((n: any) => !n.ghost).map((n: any) => n.id))
    expect(solidBefore.has('b2')).toBe(true)
    expect(solidBefore.has('b4')).toBe(false)
    await select(el, 'blaze')
    await settle(el)
    const framed = graphStub().framed
    expect(framed).toHaveLength(1)
    expect(framed[0][0]).toBe('blaze')
    // The words the click brought out in full, and none that were already there.
    expect([...framed[0].slice(1)].sort()).toEqual(['b4', 'b5', 'b6', 'b7', 'b8', 'b9'])
  })

  it('leaves the camera alone when a click loads no new word', async () => {
    // flame's one word, spark, is already on the graph in full from its glimpse.
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    await select(el, 'flame')
    await settle(el)
    expect(graphStub().framed).toEqual([])
  })

  it('Forward after Back redoes the re-centre', async () => {
    await select(el, 'blaze')
    await recentre()
    history.back()
    await settle(el)
    history.forward()
    await settle(el)
    expect(central()).toBe('blaze')
    expect((el as any).currentWord).toBe('blaze')
  })

  it('Back after a double-click start-over restores the old graph with its expansions', async () => {
    await select(el, 'blaze')
    const before = nodeIds()
    const show = vi.spyOn(undoToast(), 'show')

    await navigate('flame', flameLookup)
    expect(central()).toBe('flame')
    expect(nodeIds()).not.toContain('b9')
    expect(show).toHaveBeenCalledWith('undo-started-over', expect.any(Number))

    vi.mocked(lookupWord).mockClear()
    history.back()
    await settle(el)

    expect(central()).toBe('fire')
    expect(nodeIds()).toEqual(before)
    expect(lookupWord).not.toHaveBeenCalled()
    // The restored graph still expands as before.
    await select(el, 'holocaust')
    expect(lookupWord).toHaveBeenCalledWith('holocaust')
  })

  it('Back restores the forest of the word it returns to', async () => {
    await navigate('flame', flameLookup)
    expect((el as any).forestState.word).toBe('flame')
    history.back()
    await settle(el)
    expect((el as any).forestState.word).toBe('fire')
  })

  it('a start-over on the source itself is still undoable', async () => {
    await select(el, 'blaze')
    await navigate('fire', mockResult)
    expect(nodeIds()).not.toContain('b9')
    history.back()
    await settle(el)
    expect(nodeIds()).toContain('b9')
  })

  it('drops an expansion that resolves after Back replaced the graph', async () => {
    await select(el, 'blaze')
    await recentre()
    let resolve!: (r: LookupResult) => void
    const others = vi.mocked(lookupWord).getMockImplementation()!
    vi.mocked(lookupWord).mockImplementation(w => w === 'holocaust' ? new Promise(r => { resolve = r }) : others(w))
    el.shadowRoot!.querySelector('mf-force-graph')?.dispatchEvent(new CustomEvent('mf-node-select', {
      detail: (el as any).graphData.nodes.find((n: any) => n.id === 'holocaust'), bubbles: true, composed: true,
    }))
    history.back()
    await settle(el)
    resolve({ word: 'holocaust', senses: [{ synset_id: 'h', pos: 'noun', definition: 'x', synonyms: [{ word: 'holo-x', synset_id: 'x' }], relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] } }] })
    await settle(el)
    expect(nodeIds()).not.toContain('holo-x')
  })

  it('Back to an entry it holds no snapshot for looks the word up afresh', async () => {
    history.replaceState({ mfView: 'from-an-earlier-page-load' }, '', '#/word/ember')
    window.dispatchEvent(new PopStateEvent('popstate', { state: { mfView: 'from-an-earlier-page-load' } }))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await settle(el)
    expect(lookupWord).toHaveBeenCalledWith('ember')
  })
})

describe('MfApp two levels of synonyms', () => {
  let el: MfApp

  const word = (w: string, synonyms: string[], rel: Partial<Record<'hypernyms' | 'hyponyms' | 'similar', string[]>> = {}): LookupResult => ({
    word: w,
    senses: [{
      synset_id: `${w}-s`, pos: 'noun', definition: w,
      synonyms: synonyms.map(x => ({ word: x, synset_id: `${x}-s` })),
      relations: {
        hypernyms: (rel.hypernyms ?? []).map(x => ({ word: x, synset_id: `${x}-s` })),
        hyponyms: (rel.hyponyms ?? []).map(x => ({ word: x, synset_id: `${x}-s` })),
        similar: (rel.similar ?? []).map(x => ({ word: x, synset_id: `${x}-s` })),
        antonyms: [],
      },
    }],
  })
  const range = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i + 1}`)
  const dict: Record<string, LookupResult> = {
    fire: word('fire', ['blaze', 'flame'], { hypernyms: ['heat'], hyponyms: ['bonfire'] }),
    blaze: word('blaze', range('b', 9)),
    flame: word('flame', range('f', 2)),
    bonfire: word('bonfire', ['x1']),
    b1: word('b1', ['b1a']),
    b5: word('b5', ['b5a']),
  }
  const lookup = (w: string) => Promise.resolve(dict[w] ?? word(w, []))
  const lookups = lookupsFrom(lookup)

  const nodes = () => (el as any).graphData.nodes as Array<{ id: string; ghost?: boolean; relationType: string }>
  const node = (id: string) => nodes().find(n => n.id === id)
  const graph = () => el.shadowRoot!.querySelector('mf-force-graph') as any
  // Every word asked for, one at a time or in a batch.
  const lookedUp = () => [...vi.mocked(lookupWord).mock.calls.map(c => c[0]), ...vi.mocked(lookupWords).mock.calls.flatMap(c => c[0])]
  const clearLookups = () => { vi.mocked(lookupWord).mockClear(); vi.mocked(lookupWords).mockClear() }

  async function flush(): Promise<void> {
    for (let i = 0; i < 5; i++) await settle(el)
  }

  async function click(id: string): Promise<void> {
    graph().dispatchEvent(new CustomEvent('mf-node-select', { detail: node(id), bubbles: true, composed: true }))
    await flush()
  }

  beforeEach(async () => {
    history.replaceState(null, '', '#')
    localStorage.removeItem('mf-reach') // a test that raised the reach left it stored
    vi.mocked(lookupWord).mockReset()
    vi.mocked(lookupWord).mockImplementation(lookup)
    vi.mocked(lookupWords).mockReset()
    vi.mocked(lookupWords).mockImplementation(lookups) // the same dictionary as lookupWord
    el = new MfApp()
    document.body.appendChild(el)
    await settle(el)
    await search(el, 'fire')
    await flush()
  })

  afterEach(() => {
    document.body.removeChild(el)
    vi.restoreAllMocks()
    history.replaceState(null, '', '#')
  })

  it('a search shows each synonym with 3 of its own synonyms in full and 5 ghosted', () => {
    expect(range('b', 3).map(id => node(id)?.ghost)).toEqual([undefined, undefined, undefined])
    expect(range('b', 8).slice(3).map(id => node(id)?.ghost)).toEqual([true, true, true, true, true])
    expect(node('b9')).toBeUndefined()
    expect(node('f1')).toBeDefined()
  })

  it('shows synonyms only by default; other relations stay hidden and unglimpsed', () => {
    expect([...graph().hiddenRelations].sort()).toEqual(['hypernym', 'hyponym', 'similar'])
    expect(node('bonfire')).toBeDefined() // fetched, but hidden by the graph
    expect(lookedUp()).not.toContain('bonfire')
  })

  it('ticking a relation shows it and glimpses its words', async () => {
    el.shadowRoot!.querySelector('mf-results-panel')!.dispatchEvent(new CustomEvent('mf-relations-change', {
      detail: { hidden: new Set(['hypernym', 'similar']) }, bubbles: true, composed: true,
    }))
    await flush()
    expect([...graph().hiddenRelations].sort()).toEqual(['hypernym', 'similar'])
    expect(lookedUp()).toContain('bonfire')
    expect(node('x1')).toBeDefined()
    expect(lookedUp()).not.toContain('heat')
  })

  it('waits to glimpse a word its rarity hides, and glimpses it once shown', async () => {
    ;(el as any).showUnusual = false // the fixture words carry no rarity, so read as unusual
    await settle(el)
    clearLookups()
    await search(el, 'fire')
    await flush()
    expect(lookedUp()).toEqual(['fire'])

    ;(el as any).showUnusual = true
    await flush()
    expect(lookedUp()).toEqual(expect.arrayContaining(['blaze', 'flame']))
  })

  // Rule: a search's nearby words are fetched in one request, not one per word.
  it('fetches the nearby words of a search in one request', () => {
    expect(vi.mocked(lookupWords).mock.calls).toEqual([[['blaze', 'flame']]])
    expect(vi.mocked(lookupWord).mock.calls).toEqual([['fire']])
  })

  // Rule: the graph is told it is loading exactly while the activity panel is busy,
  // so held words go free as the throbber stops.
  it('tells the graph it is loading until the batch lands', async () => {
    let release!: () => void
    vi.mocked(lookupWords).mockImplementation(words => words.includes('ray')
      ? new Promise(r => { release = () => r({ results: [word('ray', ['r1']), word('glow', [])], missing: [] }) })
      : lookups(words))
    vi.mocked(lookupWord).mockImplementation(w => w === 'sun' ? Promise.resolve(word('sun', ['ray', 'glow'])) : lookup(w))
    await search(el, 'sun')
    await flush()
    const fg = el.shadowRoot!.querySelector('mf-force-graph') as unknown as { loading: boolean }
    expect(fg.loading).toBe(true)
    release()
    await flush()
    expect(fg.loading).toBe(false)
  })

  // Rule: a batch of glimpses reaches the graph in one update, however many words it holds.
  it('sends a batch to the graph in one update', async () => {
    let release!: () => void
    vi.mocked(lookupWord).mockImplementation(w => w === 'sun' ? Promise.resolve(word('sun', ['ray', 'glow', 'beam'])) : lookup(w))
    vi.mocked(lookupWords).mockImplementation(words => words.includes('ray')
      ? new Promise(r => { release = () => r({ results: words.map(w => word(w, [`${w}1`])), missing: [] }) })
      : lookups(words))
    await search(el, 'sun')
    await flush()
    const feeds = vi.fn()
    const proto = Object.getPrototypeOf(graph())
    const desc = Object.getOwnPropertyDescriptor(proto, 'graphData')!
    Object.defineProperty(graph(), 'graphData', {
      configurable: true,
      get() { return desc.get!.call(this) },
      // Only a new value is an update; Lit may re-set the same object, which changes nothing.
      set(v) { if (v !== desc.get!.call(this)) feeds(); desc.set!.call(this, v) },
    })
    const recompose = vi.spyOn(el as any, 'recomposeGraph')
    release()
    await flush()
    expect(recompose).toHaveBeenCalledTimes(1) // a recomposition per word would still reach the graph as one update
    expect(feeds).toHaveBeenCalledTimes(1)
    expect(['ray', 'glow', 'beam'].map(w => node(`${w}1`) !== undefined)).toEqual([true, true, true])
    delete (graph() as Record<string, unknown>).graphData
  })

  it('clicking a glimpsed word reuses its lookup, solidifies its ghosts and glimpses each of its words', async () => {
    clearLookups()
    await click('blaze')
    expect(lookedUp()).not.toContain('blaze')
    expect(range('b', 8).every(id => !node(id)!.ghost)).toBe(true)
    expect(node('b9')).toBeDefined() // the full expansion adds the rest
    expect(lookedUp()).toEqual(expect.arrayContaining(['b1', 'b5']))
    expect(node('b1a')).toBeDefined()
    expect(node('b5a')).toBeDefined()
  })

  it('clicking a ghost makes it solid and glimpses its words', async () => {
    expect(node('b5')!.ghost).toBe(true)
    await click('b5')
    expect(node('b5')!.ghost).toBeFalsy()
    expect(node('b5a')).toBeDefined()
  })

  // Rule: a batch that lands after a new search changes nothing.
  it('drops a batch that lands after a new search', async () => {
    let release!: () => void
    vi.mocked(lookupWords).mockImplementation(words => words.includes('blaze')
      ? new Promise(r => { release = () => void lookups(words).then(r) })
      : lookups(words))
    await search(el, 'fire')
    await flush()
    vi.mocked(lookupWord).mockImplementation(w => w === 'water' ? Promise.resolve(word('water', ['aqua'])) : lookup(w))
    const asked = vi.mocked(lookupWords).mock.calls.length
    await search(el, 'water')
    await flush()
    release()
    await flush()
    expect(node('b1')).toBeUndefined()
    expect(node('aqua')).toBeDefined()
    expect((el as any).glimpsed.has('blaze')).toBe(false)
    expect(vi.mocked(lookupWords).mock.calls).toHaveLength(asked + 1) // water's own batch, and none from the stale landing
  })

  // Rule: a failed batch marks every word in it failed, once, and none is retried.
  it('logs a failed batch once and does not retry its words', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(lookupWords).mockImplementation(words => words.includes('flame') ? Promise.reject(new Error('down')) : lookups(words))
    clearLookups()
    await search(el, 'fire')
    await flush()
    const failures = warn.mock.calls.filter(c => String(c[0]).includes('glimpse failed'))
    expect(failures).toHaveLength(1)
    expect(failures[0][1]).toMatchObject({ words: 2 })
    expect((el as any).progress.glimpses).toMatchObject({ failed: 2, done: 0 })
    el.setReach(1)
    el.setReach(3)
    await flush()
    await click('blaze') // a click is its own lookup; the batch's words are not asked again
    expect(vi.mocked(lookupWords).mock.calls.filter(c => c[0].includes('blaze'))).toHaveLength(1)
    expect(lookedUp().filter(w => w === 'flame')).toHaveLength(1)
  })

  // Rule: a word the server has no entry for is done with nothing, and is not asked again.
  it('does not ask again for a word the batch reports missing', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    vi.mocked(lookupWords).mockImplementation(words => Promise.resolve({
      results: words.filter(w => w !== 'flame').map(w => dict[w] ?? word(w, [])),
      missing: words.filter(w => w === 'flame'),
    }))
    clearLookups()
    await search(el, 'fire')
    await flush()
    expect((el as any).progress.glimpses).toMatchObject({ done: 2, failed: 0 })
    expect(debug.mock.calls.some(c => String(c[0]).includes('missing'))).toBe(true)
    el.setReach(1)
    el.setReach(3)
    await flush()
    expect(lookedUp().filter(w => w === 'flame')).toHaveLength(1)
    await search(el, 'water') // a view restored by Back remembers it too
    await flush()
    history.back()
    await flush()
    expect(node('blaze')).toBeDefined() // reached the state: fire's view is back
    expect(lookedUp().filter(w => w === 'flame')).toHaveLength(1)
  })

  // Rule: a word expanded by a click while its batch was in flight keeps its expansion, and its lookup is kept.
  it('keeps the expansion of a word clicked while its batch was in flight', async () => {
    let release!: () => void
    vi.mocked(lookupWords).mockImplementation(words => words.includes('blaze')
      ? new Promise(r => { release = () => void lookups(words).then(r) })
      : lookups(words))
    clearLookups()
    await search(el, 'fire')
    await flush()
    // The click's lookup of blaze shows one word, where the batch's shows nine.
    vi.mocked(lookupWord).mockImplementation(w => w === 'blaze' ? Promise.resolve(word('blaze', ['b1'])) : lookup(w))
    await click('blaze')
    expect(node('b1')).toBeDefined()
    expect(node('b2')).toBeUndefined() // reached the state: blaze is open on its own lookup
    release()
    await flush()
    expect(node('b2')).toBeUndefined() // the batch did not merge over the expansion
    expect((el as any).glimpsed.has('blaze')).toBe(true) // its lookup is still kept
    expect((el as any).glimpsed.has('flame')).toBe(true) // the rest of the batch merged
    expect(node('f1')).toBeDefined()
  })
})

describe('mf-app metaphor forest', () => {
  const forest = patienceFixture as ForestResponse
  const patienceLookup: LookupResult = {
    word: 'patience',
    senses: [{
      synset_id: '1', pos: 'noun', definition: 'good-natured tolerance of delay',
      synonyms: [{ word: 'forbearance', synset_id: '1' }],
      relations: { hypernyms: [], hyponyms: [], similar: [{ word: 'escapement', synset_id: '9' }], antonyms: [] },
    }],
  }
  const otherLookup: LookupResult = { ...patienceLookup, word: 'bureaucracy', senses: [] }

  let el: MfApp
  // Also waits for the graph's own update, which rejects if updated() threw, so
  // these tests only pass when the forest props were applied in full.
  const settle = async () => {
    await new Promise(r => setTimeout(r, 20))
    await el.updateComplete
    await (el.shadowRoot!.querySelector('mf-force-graph') as unknown as { updateComplete?: Promise<boolean> } | null)?.updateComplete
  }
  const panel = () => el.shadowRoot!.querySelector('mf-forest-panel') as HTMLElement & { state: any; lit: ReadonlySet<string> | null }
  const graph = () => el.shadowRoot!.querySelector('mf-force-graph') as HTMLElement & { graphData: GraphData; forest: any; forestVisible: boolean; forestLit: ReadonlySet<string> | null }
  const panelEvent = (detail: unknown) => panel().dispatchEvent(new CustomEvent('mf-forest-event', { detail, bubbles: true, composed: true }))
  const metaphorLinks = () => graph().graphData.links.filter(l => l.metaphor)
  // A forest call the test resolves by hand, recording the signal it was given.
  function deferredForest() {
    const calls: { word: string; maxHops: number; signal: AbortSignal; fresh: boolean | undefined; resolve: (r: ForestResponse) => void; reject: (e: unknown) => void }[] = []
    vi.mocked(fetchForest).mockImplementation((word, maxHops, signal, fresh) => new Promise((resolve, reject) => {
      calls.push({ word, maxHops, signal: signal!, fresh, resolve, reject })
    }))
    return calls
  }
  async function lookUp(result: LookupResult) {
    vi.mocked(lookupWord).mockResolvedValueOnce(result)
    ;(el as any).doLookup(result.word)
    await settle()
  }

  beforeEach(async () => {
    window.location.hash = ''
    vi.mocked(fetchForest).mockReset()
    vi.mocked(streamForest).mockReset()
    // The tests above resolve a whole forest; a whole answer arrives on the
    // stream as a lone done, as a cache hit does.
    vi.mocked(streamForest).mockImplementation(async (word, maxHops, onEvent, signal, fresh) => {
      onEvent({ type: 'done', forest: await fetchForest(word, maxHops, signal, fresh) })
    })
    vi.mocked(lookupWord).mockReset()
    vi.mocked(fetchSavedForests).mockReset()
    vi.mocked(fetchSavedForests).mockResolvedValue([])
    el = new MfApp()
    document.body.appendChild(el)
    await settle()
    await lookUp(patienceLookup)
  })

  describe('saved forests', () => {
    const copy = (f: ForestResponse): ForestResponse => JSON.parse(JSON.stringify(f))
    const other: ForestResponse = { ...forest, endpoints: forest.endpoints.slice(0, 2) }

    // Rule: browsing saved forests never asks for a forest; only Forge does.
    it('lists the saved forests once a forest lands, and Next redraws the graph without a forest request', async () => {
      vi.mocked(fetchForest).mockResolvedValue(forest)
      vi.mocked(fetchSavedForests).mockResolvedValue([copy(forest), copy(other)])
      panelEvent({ type: 'forge' })
      await settle()
      expect(fetchSavedForests).toHaveBeenCalledWith('patience', forest.max_hops, expect.any(AbortSignal))
      expect(panel().state).toMatchObject({ savedIndex: 0 })
      expect(metaphorLinks()).toHaveLength(forest.edges.length)
      const before = graph().forest

      panelEvent({ type: 'browse', step: 1 })
      await settle()
      expect(panel().state.savedIndex).toBe(1)
      expect(panel().state.content.response.endpoints).toHaveLength(2)
      expect(graph().forest).not.toBe(before)
      expect(metaphorLinks()).toHaveLength(forest.edges.length)
      expect(streamForest).toHaveBeenCalledTimes(1)
      expect(fetchSavedForests).toHaveBeenCalledTimes(1)
    })

    it('a failed list keeps the forest and offers no browsing', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.mocked(fetchForest).mockResolvedValue(forest)
      vi.mocked(fetchSavedForests).mockRejectedValue(new Error('down'))
      panelEvent({ type: 'forge' })
      await settle()
      expect(panel().state).toMatchObject({ content: { kind: 'forest' }, saved: [] })
      expect(warn).toHaveBeenCalled()
    })
  })

  afterEach(() => {
    el.remove()
    window.location.hash = ''
  })

  it('shows the forest panel in browse mode once a word is looked up, for that word', () => {
    expect(panel()).not.toBeNull()
    expect(panel().state.word).toBe('patience')
  })

  it('Forge asks for a forest for the committed word with the chosen max hops', async () => {
    const calls = deferredForest()
    panelEvent({ type: 'set-max-hops', maxHops: 4 })
    panelEvent({ type: 'forge' })
    await settle()
    expect(calls.map(c => [c.word, c.maxHops])).toEqual([['patience', 4]])
    expect(panel().state.request.kind).toBe('loading')
  })

  // Rule: the first Forge for a word may be served from the server's cache;
  // New forest (a forest is already shown) always asks for a fresh one.
  it('asks for a fresh forest only once a forest is shown', async () => {
    const calls = deferredForest()
    panelEvent({ type: 'forge' })
    await settle()
    calls[0].resolve(forest)
    await settle()
    panelEvent({ type: 'forge' })
    await settle()
    expect(calls.map(c => c.fresh)).toEqual([false, true])
  })

  // Floor 12 end to end: two activations before the response issue one request.
  it('issues one request for two Forge presses before the response', async () => {
    const calls = deferredForest()
    panelEvent({ type: 'forge' })
    panelEvent({ type: 'forge' })
    await settle()
    expect(fetchForest).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(1)
  })

  it('overlays the forest on the browse graph and hands the overlay to the graph', async () => {
    const calls = deferredForest()
    panelEvent({ type: 'forge' })
    await settle()
    calls[0].resolve(forest)
    await settle()
    expect(metaphorLinks()).toHaveLength(forest.edges.length)
    expect(graph().forest.byNodeId.get('escapement').role).toBe('endpoint')
    expect(graph().graphData.nodes.filter(n => n.id === 'escapement')).toHaveLength(1)
    expect(panel().state.content.kind).toBe('forest')
  })

  // Rule: a response for a word that is no longer current never renders.
  it('aborts and drops a forest whose word was replaced by another lookup', async () => {
    const calls = deferredForest()
    panelEvent({ type: 'forge' })
    await settle()
    await lookUp(otherLookup)
    expect(calls[0].signal.aborted).toBe(true)
    // A new request for the new word is in flight. The late answer to the old
    // request even names the new word, so only the sequence number can reject it.
    panelEvent({ type: 'forge' })
    await settle()
    expect(calls.map(c => c.word)).toEqual(['patience', 'bureaucracy'])
    const bureaucracyForest = { ...forest, source: 'bureaucracy' }
    calls[0].resolve(bureaucracyForest)
    await settle()
    expect(metaphorLinks()).toHaveLength(0)
    expect(panel().state).toMatchObject({ word: 'bureaucracy', content: { kind: 'none' }, request: { kind: 'loading' } })

    calls[1].resolve(bureaucracyForest)
    await settle()
    expect(panel().state).toMatchObject({ content: { kind: 'forest' }, request: { kind: 'idle' } })
  })

  it('keeps the forest through a repeat lookup of the same word and a second-order expansion', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    await lookUp(patienceLookup)
    expect(metaphorLinks()).toHaveLength(forest.edges.length)

    vi.mocked(lookupWord).mockResolvedValueOnce({ ...patienceLookup, word: 'forbearance' })
    graph().dispatchEvent(new CustomEvent('mf-node-select', {
      detail: { id: 'forbearance', word: 'forbearance', relationType: 'synonym', val: 4, order: 1 }, bubbles: true, composed: true,
    }))
    await settle()
    expect(metaphorLinks()).toHaveLength(forest.edges.length)
  })

  it('clears the forest when another word is committed', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    await lookUp(otherLookup)
    expect(metaphorLinks()).toHaveLength(0)
    expect(graph().forest).toBeNull()
  })

  it('shows a failure kind in the panel and keeps a shown forest', async () => {
    const { ForestError } = await import('@/api/client')
    vi.mocked(fetchForest).mockResolvedValueOnce(forest).mockRejectedValueOnce(new ForestError('busy', 429, 12))
    panelEvent({ type: 'forge' })
    await settle()
    panelEvent({ type: 'forge' })
    await settle()
    expect(panel().state.request).toEqual({ kind: 'failed', error: 'busy', retryAfterSeconds: 12, alternatives: null })
    expect(metaphorLinks()).toHaveLength(forest.edges.length)
  })

  describe('when no new forest can be made', () => {
    const refusal = async (kind: string, storedHops: number[], retryAfterSeconds: number | null = null) => {
      const { ForestError } = await import('@/api/client')
      const alternatives = { storedHops, suggestions: [{ word: 'anchor', forestId: 8 }] }
      return new (ForestError as any)(kind, retryAfterSeconds === null ? 503 : 429, retryAfterSeconds, alternatives)
    }
    const primaryHeld = () => panel().shadowRoot!.querySelector('[data-testid="forest-primary"]')!.getAttribute('aria-disabled') === 'true'

    it('a repeat search for the same word frees Forge', async () => {
      vi.mocked(fetchForest).mockRejectedValue(await refusal('not-stored', []))
      panelEvent({ type: 'forge' })
      await settle()
      expect(primaryHeld()).toBe(true)
      await lookUp(patienceLookup)
      expect(primaryHeld()).toBe(false)
      panelEvent({ type: 'forge' })
      await settle()
      expect(fetchForest).toHaveBeenCalledTimes(2)
    })

    // Rule: a ceiling holds Forge for the time the server gave, no longer; a
    // server with no key gives no time, so nothing is set to run.
    describe('while the clock runs', () => {
      const turn = async () => { await vi.advanceTimersByTimeAsync(0); await el.updateComplete; await panel()?.updateComplete }
      const refuseWith = async (seconds: number | null) => {
        vi.mocked(fetchForest).mockRejectedValue(await refusal('not-stored', [], seconds))
        // Not the animation frames: an hour of them would take minutes to step through.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
        panelEvent({ type: 'forge' })
        await turn()
        expect(primaryHeld()).toBe(true)
      }
      afterEach(() => { vi.useRealTimers() })

      it('frees Forge when the ceiling lifts, and not before', async () => {
        await refuseWith(3600)
        await vi.advanceTimersByTimeAsync(3_599_000)
        expect(primaryHeld()).toBe(true)
        await vi.advanceTimersByTimeAsync(1000)
        await turn()
        expect(primaryHeld()).toBe(false)
        expect(panel().state.request).toEqual({ kind: 'idle' })
        expect(fetchForest).toHaveBeenCalledTimes(1) // freed, not retried for them
      })

      it('goes by its own clock when the page was asleep', async () => {
        let now = 5_000
        ;(el as any).now = () => now
        await refuseWith(3600)
        now += 3_600_000
        document.dispatchEvent(new Event('visibilitychange'))
        await turn()
        expect(primaryHeld()).toBe(false)
      })

      it('keeps holding when the server gave no time', async () => {
        await refuseWith(null)
        await vi.advanceTimersByTimeAsync(24 * 3_600_000)
        expect(primaryHeld()).toBe(true)
      })

      it.each([
        ['the page goes', () => el.remove()],
        ['another step count is chosen', () => panelEvent({ type: 'set-max-hops', maxHops: 4 })],
      ])('leaves no timer behind once %s', async (_, leave) => {
        await refuseWith(3600)
        const held = vi.getTimerCount()
        expect(held).toBeGreaterThan(0)
        leave()
        await turn()
        expect(vi.getTimerCount()).toBe(held - 1)
      })
    })

    it('hands the panel what can be opened instead, and a second press asks for nothing', async () => {
      vi.mocked(fetchForest).mockRejectedValue(await refusal('not-stored', []))
      panelEvent({ type: 'forge' })
      await settle()
      expect(panel().state.request).toMatchObject({
        kind: 'failed', error: 'not-stored', alternatives: { storedHops: [], suggestions: [{ word: 'anchor', forestId: 8 }] },
      })
      panelEvent({ type: 'forge' })
      await settle()
      expect(fetchForest).toHaveBeenCalledTimes(1)
    })

    // Rule: showing a stored forest only reads the saved ones. The forge route
    // could make a new one if the stored row had gone or the ceiling had lifted.
    describe('showing the stored forest', () => {
      const five = { ...forest, max_hops: 5, id: 12 }
      const offer = async (over: 'nothing' | 'a forest') => {
        if (over === 'a forest') {
          vi.mocked(fetchForest).mockResolvedValueOnce(forest)
          panelEvent({ type: 'forge' })
          await settle()
        }
        vi.mocked(fetchForest).mockRejectedValueOnce(await refusal(over === 'nothing' ? 'not-stored' : 'no-new-forests', [5]))
        panelEvent({ type: 'forge' })
        await settle()
        expect(panel().state.request.kind).toBe('failed')
        vi.mocked(streamForest).mockClear()
        vi.mocked(fetchForest).mockClear()
        vi.mocked(fetchSavedForests).mockClear()
      }
      afterEach(() => {
        expect(streamForest).not.toHaveBeenCalled()
        expect(fetchForest).not.toHaveBeenCalled()
      })

      it.each(['nothing', 'a forest'] as const)('over %s, reads the newest saved one and shows it', async over => {
        await offer(over)
        vi.mocked(fetchSavedForests).mockResolvedValue([five, { ...five, id: 11 }])
        panelEvent({ type: 'show-stored', maxHops: 5 })
        await settle()
        expect(vi.mocked(fetchSavedForests).mock.calls[0]).toEqual(['patience', 5, expect.any(AbortSignal)])
        expect(panel().state).toMatchObject({
          maxHops: 5, request: { kind: 'idle' }, content: { kind: 'forest', response: { id: 12 } }, savedIndex: 0,
        })
      })

      it('says so when it has gone, and Forge works again', async () => {
        await offer('nothing')
        vi.mocked(fetchSavedForests).mockResolvedValue([])
        panelEvent({ type: 'show-stored', maxHops: 5 })
        await settle()
        expect(panel().state).toMatchObject({ request: { kind: 'failed', error: 'stored-unavailable' }, content: { kind: 'none' } })
        const primary = panel().shadowRoot!.querySelector('[data-testid="forest-primary"]')!
        expect(primary.getAttribute('aria-disabled')).toBe('false')
      })

      it.each([
        ['network', 'network'],
        ['busy', 'busy'],
        ['failed', 'stored-unavailable'], // "couldn't grow a forest" would be wrong: nothing was being grown
      ] as const)('a %s failure of that read shows as %s, and keeps a shown forest', async (kind, shownAs) => {
        const { ForestError } = await import('@/api/client')
        await offer('a forest')
        vi.mocked(fetchSavedForests).mockRejectedValue(new ForestError(kind, 0, null))
        panelEvent({ type: 'show-stored', maxHops: 5 })
        await settle()
        expect(panel().state).toMatchObject({ request: { kind: 'failed', error: shownAs }, content: { kind: 'forest', response: forest } })
      })

      it('is dropped and aborted when another word is looked up', async () => {
        await offer('nothing')
        let signal: AbortSignal | undefined
        vi.mocked(fetchSavedForests).mockImplementation((_w, _h, s) => { signal = s; return new Promise(() => {}) })
        panelEvent({ type: 'show-stored', maxHops: 5 })
        await lookUp(otherLookup)
        expect(signal!.aborted).toBe(true)
        expect(panel().state).toMatchObject({ word: 'bureaucracy', request: { kind: 'idle' }, content: { kind: 'none' } })
      })
    })
  })

  it('hides the forest from the graph without re-feeding the graph data', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    const fed = graph().graphData
    panelEvent({ type: 'set-on-graph', onGraph: false })
    await settle()
    expect(graph().forestVisible).toBe(false)
    expect(graph().graphData).toBe(fed)
  })

  it('lights the paths through a hovered graph node, on the graph and in the panel', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    graph().dispatchEvent(new CustomEvent('mf-forest-hover', { detail: { target: { kind: 'node', id: 'dormant seed' } }, bubbles: true, composed: true }))
    await settle()
    expect(graph().forestLit).toEqual(new Set([key('seed vault'), key('controlled burn')]))
    expect(panel().lit).toEqual(new Set([key('seed vault'), key('controlled burn')]))
    graph().dispatchEvent(new CustomEvent('mf-forest-hover', { detail: { target: null }, bubbles: true, composed: true }))
    await settle()
    expect(graph().forestLit).toBeNull()
  })

  // Rule: the graph's forest motion wakes on a new graph, forest, lit set or
  // selection, compared by reference (mf-force-graph's motionSourcesChanged), so a
  // render that changes none of them hands the graph the same objects.
  it('hands the graph the same graph, forest, lit paths and selection on a render where none of them changed', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    const hover = () => graph().dispatchEvent(new CustomEvent('mf-forest-hover', { detail: { target: { kind: 'node', id: 'dormant seed' } }, bubbles: true, composed: true }))
    hover()
    await settle()
    const g = graph() as ReturnType<typeof graph> & { forestSelectedId: string | null }
    const seen = () => [g.graphData, g.forest, g.forestVisible, g.forestLit, g.forestSelectedId]
    const before = seen()
    // Each is really there, so the comparison below cannot pass on nulls.
    expect(g.forest).not.toBeNull()
    expect(g.forestVisible).toBe(true)
    expect(g.forestLit!.size).toBeGreaterThan(0)
    expect(metaphorLinks().length).toBeGreaterThan(0)
    // An unrelated render, a resize, and the same word hovered again.
    const render = vi.spyOn(el as unknown as { render: () => unknown }, 'render')
    el.requestUpdate()
    await settle()
    window.dispatchEvent(new Event('resize'))
    await settle()
    hover()
    await settle()
    expect(render).toHaveBeenCalled()
    render.mockRestore()
    const after = seen()
    after.forEach((v, i) => expect(v, `prop ${i}`).toBe(before[i]))
  })

  it('marks the endpoint of a path chosen with Highlight path, and the head of a selected link', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    panelEvent({ type: 'select', target: pt('varve') })
    await settle()
    expect((graph() as any).forestSelectedId).toBe('varve')
    panelEvent({ type: 'select', target: { kind: 'link', source: 'peat bog', target: 'bog body' } })
    await settle()
    expect((graph() as any).forestSelectedId).toBe('bog body')
  })

  it('a graph selection lights its paths until it is cleared', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    graph().dispatchEvent(new CustomEvent('mf-forest-select', { detail: { target: { kind: 'node', id: 'keloid' } }, bubbles: true, composed: true }))
    await settle()
    expect(graph().forestLit).toEqual(new Set([key('keloid')]))
    expect((graph() as any).forestSelectedId).toBe('keloid')
    graph().dispatchEvent(new CustomEvent('mf-forest-select', { detail: { target: null }, bubbles: true, composed: true }))
    await settle()
    expect(graph().forestLit).toBeNull()
    expect((graph() as any).forestSelectedId).toBeNull()
  })

  // Rule: a lookup started from the forest never breaks the page.
  it('a forest lookup that 404s leaves the search box, the forest and the app as they were, and says so', async () => {
    const { ApiError } = await import('@/api/client')
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    const toast = el.shadowRoot!.querySelector('mf-toast') as unknown as { show: (m: string, d?: number) => void }
    const shown = vi.spyOn(toast, 'show')
    vi.mocked(lookupWord).mockRejectedValueOnce(new ApiError('not found', 404))
    panel().dispatchEvent(new CustomEvent('mf-forest-lookup', { detail: { word: 'seed vault' }, bubbles: true, composed: true }))
    await settle()
    expect(lookupWord).toHaveBeenLastCalledWith('seed vault')
    expect((el as any).appState).toBe('ready')
    expect(el.shadowRoot!.querySelector('.error-message')).toBeNull()
    expect((el.shadowRoot!.querySelector('mf-search-bar') as any).value).toBe('patience')
    expect(metaphorLinks()).toHaveLength(forest.edges.length)
    expect(shown).toHaveBeenCalledWith('forest-lookup-missing', 5000)
  })

  it('double-clicking a forest node looks it up softly; a thesaurus node keeps the normal lookup', async () => {
    const { ApiError } = await import('@/api/client')
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    vi.mocked(lookupWord).mockRejectedValueOnce(new ApiError('not found', 404))
    graph().dispatchEvent(new CustomEvent('mf-node-navigate', { detail: { id: 'varve', word: 'varve' }, bubbles: true, composed: true }))
    await settle()
    expect((el as any).appState).toBe('ready')

    vi.mocked(lookupWord).mockRejectedValueOnce(new ApiError('not found', 404))
    graph().dispatchEvent(new CustomEvent('mf-node-navigate', { detail: { id: 'forbearance', word: 'forbearance' }, bubbles: true, composed: true }))
    await settle()
    expect((el as any).appState).toBe('error')
  })

  it('a forest lookup that succeeds navigates to the word', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    vi.mocked(lookupWord).mockResolvedValueOnce({ ...patienceLookup, word: 'escapement' })
    panel().dispatchEvent(new CustomEvent('mf-forest-lookup', { detail: { word: 'escapement' }, bubbles: true, composed: true }))
    await settle()
    expect((el as any).result.word).toBe('escapement')
    expect(panel().state.word).toBe('escapement')
    expect(metaphorLinks()).toHaveLength(0)
  })

  describe('streaming', () => {
    // A stream the test drives by hand; it rejects with an AbortError when aborted, as fetch does.
    function deferredStream() {
      const calls: { word: string; fresh: boolean | undefined; signal: AbortSignal; emit: (e: ForestStreamEvent) => void; finish: () => void }[] = []
      vi.mocked(streamForest).mockImplementation((word, _maxHops, onEvent, signal, fresh) => new Promise<void>((resolve, reject) => {
        calls.push({ word, fresh, signal: signal!, emit: onEvent, finish: resolve })
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      }))
      return calls
    }
    const hop = (pathId: string, from: string, to: string): ForestStreamEvent => ({ type: 'hop', pathId, facet: Number(pathId[1]), from, to, ground: `${from} to ${to}` })
    const linkTo = (target: string) => metaphorLinks().find(l => l.metaphor!.forestTarget === target)
    const nodeOf = (id: string) => graph().graphData.nodes.find(n => n.id === id)
    async function forging() {
      const calls = deferredStream()
      panelEvent({ type: 'forge' })
      await settle()
      expect(calls).toHaveLength(1)
      return calls[0]
    }

    it('Forge and New forest go through the stream', async () => {
      const call = await forging()
      expect(call.word).toBe('patience')
      expect(call.fresh).toBe(false)
      expect(fetchForest).not.toHaveBeenCalled()
    })

    // Rule: hops show on the graph as they arrive; the panel list waits for a judged snapshot.
    it('draws pending hops on the graph at once, and lists nothing until a snapshot', async () => {
      const call = await forging()
      call.emit(hop('f0', 'patience', 'tide pool'))
      call.emit(hop('f0b0', 'tide pool', 'rock pool'))
      await settle()
      expect(panel().state.request.kind).toBe('streaming')
      expect(panel().state.content.kind).toBe('none')
      expect(linkTo('rock pool')?.metaphor!.stream).toBe('pending')
      expect(graph().forest.byNodeId.get('patience').role).toBe('source')
      call.emit({ type: 'forest', forest })
      await settle()
      expect(panel().state.content).toEqual({ kind: 'forest', response: forest })
      expect(linkTo('rock pool')?.metaphor!.stream).toBe('pending')
      expect(linkTo('varve')?.metaphor!.stream).toBeUndefined()
    })

    // Rule: the graph grows rather than jumps: a node keeps its object from first hop to final forest.
    it('keeps each node object as the stream grows and its snapshots replace one another', async () => {
      const call = await forging()
      call.emit(hop('f0', 'patience', 'lake sediment'))
      await settle()
      const sediment = nodeOf('lake sediment')
      const patience = nodeOf('patience')
      expect(sediment).toBeDefined()
      call.emit(hop('f0b0', 'lake sediment', 'varve'))
      call.emit({ type: 'kept', pathId: 'f0b0', endpoint: 'varve', score: 7 })
      call.emit({ type: 'forest', forest: { ...forest, endpoints: forest.endpoints.filter(e => e.id === 'varve') } })
      await settle()
      call.emit({ type: 'done', forest })
      await settle()
      expect(panel().state.request.kind).toBe('idle')
      expect(nodeOf('lake sediment')).toBe(sediment)
      expect(nodeOf('patience')).toBe(patience)
    })

    // Rule: a rejected path's marks fade out, then leave the graph.
    it('fades a rejected path out, then removes it', async () => {
      const call = await forging()
      call.emit(hop('f0', 'patience', 'tide pool'))
      call.emit(hop('f0b0', 'tide pool', 'rock pool'))
      await settle()
      expect(linkTo('rock pool')?.metaphor!.stream).toBe('pending')
      call.emit({ type: 'rejected', pathId: 'f0b0', reason: 'low_score' })
      call.emit({ type: 'rejected', pathId: 'f0', reason: 'invalid' })
      await settle()
      expect(linkTo('rock pool')?.metaphor!.stream).toBe('fading')
      expect(graph().forest.byNodeId.get('rock pool')?.stream).toBe('fading')
      await new Promise(r => setTimeout(r, 700))
      await settle()
      expect(linkTo('rock pool')).toBeUndefined()
      expect(nodeOf('rock pool')).toBeUndefined()
    })

    it('with reduced motion removes a rejected path at once', async () => {
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }))
      try {
        const call = await forging()
        call.emit(hop('f0', 'patience', 'tide pool'))
        await settle()
        expect(linkTo('tide pool')).toBeDefined()
        call.emit({ type: 'rejected', pathId: 'f0', reason: 'invalid' })
        await settle()
        expect(linkTo('tide pool')).toBeUndefined()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    // Rule: cancel keeps what was kept and drops every pending path.
    it('Cancel aborts the stream, keeps the last snapshot and stops drawing pending paths', async () => {
      const call = await forging()
      call.emit({ type: 'forest', forest })
      call.emit(hop('f9', 'patience', 'tide pool'))
      await settle()
      expect(linkTo('tide pool')?.metaphor!.stream).toBe('pending')
      panelEvent({ type: 'cancel' })
      await settle()
      expect(call.signal.aborted).toBe(true)
      expect(panel().state).toMatchObject({ request: { kind: 'idle' }, content: { kind: 'forest', response: forest }, notice: 'cancelled' })
      expect(metaphorLinks().some(l => l.metaphor!.stream === 'pending')).toBe(false)
      // a late event from the cancelled stream changes nothing
      const before = panel().state
      call.emit(hop('f9b0', 'tide pool', 'rock pool'))
      await settle()
      expect(panel().state).toBe(before)
    })

    it('an error event fails the request and keeps the last snapshot', async () => {
      const call = await forging()
      call.emit({ type: 'forest', forest })
      call.emit({ type: 'error', kind: 'timeout' })
      call.finish()
      await settle()
      expect(panel().state.request).toEqual({ kind: 'failed', error: 'timeout', retryAfterSeconds: null })
      expect(panel().state.content).toEqual({ kind: 'forest', response: forest })
    })

    it('another word clears every streamed mark', async () => {
      const call = await forging()
      call.emit(hop('f0', 'patience', 'tide pool'))
      await settle()
      await lookUp(otherLookup)
      expect(call.signal.aborted).toBe(true)
      expect(metaphorLinks()).toHaveLength(0)
      expect(graph().forest).toBeNull()
    })
  })
})

describe('mf-app activity panel', () => {
  let el: MfApp
  const word = (w: string, synonyms: string[]): LookupResult => ({
    word: w,
    senses: [{
      synset_id: `${w}-s`, pos: 'noun', definition: w,
      synonyms: synonyms.map(x => ({ word: x, synset_id: `${x}-s` })),
      relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
    }],
  })
  const dict: Record<string, LookupResult> = {
    fire: word('fire', ['blaze', 'flame']),
    blaze: word('blaze', ['b1', 'b2']),
    flame: word('flame', ['f1']),
    water: word('water', ['aqua']),
  }
  const progress = () => el.shadowRoot!.querySelector('mf-progress-panel') as (HTMLElement & { state: any; open: boolean }) | null
  const lines = () => (progress()!.state.lines as Array<{ key: string; [k: string]: unknown }>)
  const lineOf = (key: string) => lines().find(l => l.key === key)
  const forestPanel = () => el.shadowRoot!.querySelector('mf-forest-panel') as HTMLElement
  async function flush(): Promise<void> {
    for (let i = 0; i < 6; i++) await settle(el)
  }
  async function find(w: string): Promise<void> {
    el.shadowRoot!.querySelector('mf-search-bar')!.dispatchEvent(new CustomEvent('mf-search', { detail: { word: w }, bubbles: true, composed: true }))
    await flush()
  }
  function deferredStream() {
    const calls: { emit: (e: ForestStreamEvent) => void; finish: () => void }[] = []
    vi.mocked(streamForest).mockImplementation((_w, _h, onEvent, signal) => new Promise<void>((resolve, reject) => {
      calls.push({ emit: onEvent, finish: resolve })
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    return calls
  }
  async function forge() {
    forestPanel().dispatchEvent(new CustomEvent('mf-forest-event', { detail: { type: 'forge' }, bubbles: true, composed: true }))
    await flush()
  }

  beforeEach(async () => {
    history.replaceState(null, '', '#')
    localStorage.clear()
    vi.mocked(lookupWord).mockReset()
    vi.mocked(lookupWord).mockImplementation(async w => dict[w] ?? word(w, []))
    vi.mocked(streamForest).mockReset()
    el = new MfApp()
    document.body.appendChild(el)
    await settle(el)
  })

  afterEach(() => {
    el.remove()
    vi.restoreAllMocks()
    history.replaceState(null, '', '#')
  })

  // Rule: a lookup and every glimpse it owes reach the activity log, and the log
  // ends in "All loaded" once all of them have arrived.
  it('logs the lookup and counts its glimpses to the end', async () => {
    await find('fire')
    expect(lineOf('lookup')).toMatchObject({ word: 'fire', senses: 1, words: 2 })
    expect(lineOf('nearby')).toMatchObject({ done: 2, total: 2 })
    expect(lines().at(-1)!.key).toBe('all-loaded')
  })

  // Rule: every lookup is timed by its word and every batch of glimpses by its word count.
  it('times each lookup and each batch of glimpses', async () => {
    timerStops.length = 0
    await find('fire')
    expect(timerStops).toEqual(expect.arrayContaining([
      { label: 'lookup', details: { word: 'fire', stale: false } },
      { label: 'glimpse-batch', details: { words: 2, stale: false } },
    ]))
    expect(timerStops.filter(t => t.label === 'glimpse')).toEqual([])
  })

  // Rule: words waiting for a lookup slot count toward the total from the start.
  it('counts glimpses waiting for a slot in the total', async () => {
    vi.mocked(lookupWord).mockImplementation(w => w === 'many'
      ? Promise.resolve(word('many', ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']))
      : new Promise(() => {}))
    await find('many')
    expect(lineOf('nearby')).toMatchObject({ done: 0, total: 6 })
  })

  // Rule: an expansion is pending while it loads and logged when it lands.
  it('logs an opened word', async () => {
    await find('fire')
    const node = (el as any).graphData.nodes.find((n: { id: string }) => n.id === 'blaze')
    el.shadowRoot!.querySelector('mf-force-graph')!.dispatchEvent(new CustomEvent('mf-node-select', { detail: node, bubbles: true, composed: true }))
    await flush()
    // b1, b2 and flame (a cross-link from fire's shared sense): every word blaze now leads to.
    expect(lineOf('expanded:blaze')).toMatchObject({ word: 'blaze', words: 3 })
  })

  // Rule: every word of a failed batch is counted on the failure line.
  it('counts the words of a failed batch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(lookupWord).mockImplementation(async w => {
      if (w === 'flame') throw new Error('down')
      return dict[w] ?? word(w, [])
    })
    await find('fire')
    expect(lineOf('nearby-failed')).toMatchObject({ n: 2 })
  })

  // Rule: a lookup that replaces the view replaces the log.
  it('clears the log when a new lookup lands', async () => {
    await find('fire')
    await find('water')
    expect(lineOf('lookup')).toMatchObject({ word: 'water' })
    expect(lineOf('nearby')).toMatchObject({ done: 1, total: 1 })
  })

  // Rule: the forest stream feeds the log, stage events included; a stream without stages still ends it.
  it('logs the forest stream, with and without stage events', async () => {
    await find('fire')
    const calls = deferredStream()
    await forge()
    calls[0].emit({ type: 'stage', stage: 'drafting' })
    calls[0].emit({ type: 'hop', pathId: 'f0', facet: 0, from: 'fire', to: 'hearth', ground: 'warm' })
    calls[0].emit({ type: 'stage', stage: 'judging', facet: 0, word: 'hearth' })
    await flush()
    expect(lineOf('forging')).toMatchObject({ drafted: 1, kept: 0, dropped: 0 })
    expect(lineOf('judging:0')).toMatchObject({ word: 'hearth' })
    expect(progress()!.state.forest.running).toBe(true)
    calls[0].emit({ type: 'kept', pathId: 'f0', endpoint: 'hearth', score: 8 })
    calls[0].emit({ type: 'done', forest: { ...(patienceFixture as ForestResponse), source: 'fire' } })
    calls[0].finish()
    await flush()
    expect(lineOf('forging')).toMatchObject({ kept: 1 })
    expect(lineOf('forest-ready')).toBeDefined()

    const again = deferredStream()
    forestPanel().dispatchEvent(new CustomEvent('mf-forest-event', { detail: { type: 'forge' }, bubbles: true, composed: true }))
    await flush()
    again[0].emit({ type: 'hop', pathId: 'f0', facet: 0, from: 'fire', to: 'ember', ground: 'glows' })
    again[0].emit({ type: 'done', forest: { ...(patienceFixture as ForestResponse), source: 'fire' } })
    again[0].finish()
    await flush()
    expect(progress()!.state.forest.running).toBe(false)
    expect(lines().at(-1)!.key).toBe('all-loaded')
  })

  // Rule: cancelling the forge ends the forest in the log.
  it('logs a cancelled forest', async () => {
    await find('fire')
    deferredStream()
    await forge()
    forestPanel().dispatchEvent(new CustomEvent('mf-forest-event', { detail: { type: 'cancel' }, bubbles: true, composed: true }))
    await flush()
    expect(lineOf('forest-cancelled')).toBeDefined()
    expect(progress()!.state.forest.running).toBe(false)
  })

  // Rule: while the activity panel is open the forest panel is told to leave room for it.
  it('makes the forest panel leave room while the activity panel is open', async () => {
    await find('fire')
    expect(forestPanel().classList.contains('progress-open')).toBe(false)
    progress()!.dispatchEvent(new CustomEvent('mf-progress-toggle', { detail: { open: true }, bubbles: true, composed: true }))
    await settle(el)
    expect(forestPanel().classList.contains('progress-open')).toBe(true)
  })
})

describe('mf-app lookup overlay', () => {
  let el: MfApp
  const word = (w: string, synonyms: string[]): LookupResult => ({
    word: w,
    senses: [{
      synset_id: `${w}-s`, pos: 'noun', definition: w,
      synonyms: synonyms.map(x => ({ word: x, synset_id: `${x}-s` })),
      relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
    }],
  })
  const $ = <T = HTMLElement & Record<string, any>>(sel: string) => el.shadowRoot!.querySelector(sel) as T | null
  async function flush(): Promise<void> {
    for (let i = 0; i < 6; i++) await settle(el)
  }
  async function mount(): Promise<void> {
    el = new MfApp()
    document.body.appendChild(el)
    await settle(el)
  }

  beforeEach(() => {
    history.replaceState(null, '', '#')
    localStorage.clear()
    vi.mocked(lookupWord).mockReset()
  })

  afterEach(() => {
    el.remove()
    vi.restoreAllMocks()
    localStorage.clear()
    history.replaceState(null, '', '#')
  })

  // Rule: the graph is held still during arrivals only when the hidden setting is on.
  it('passes the hidden hold-graph setting to the graph, off by default', async () => {
    await mount()
    expect($('mf-force-graph')!.holdOnArrival).toBe(false)
    el.remove()
    localStorage.setItem('mf-hold-graph', '1')
    await mount()
    expect($('mf-force-graph')!.holdOnArrival).toBe(true)
  })

  // Rule: while nearby words are owed the graph takes no input and the overlay is
  // active; when the last one lands, both end together.
  it('locks the graph and shows the overlay until the last nearby word lands', async () => {
    const pending: Array<() => void> = []
    vi.mocked(lookupWord).mockImplementation(w => w === 'fire'
      ? Promise.resolve(word('fire', ['blaze', 'flame']))
      : new Promise(r => pending.push(() => r(word(w, [])))))
    await mount()
    expect($('mf-force-graph')!.hasAttribute('inert')).toBe(false)
    await search(el, 'fire')
    await flush()
    expect(pending.length).toBeGreaterThan(0)
    expect($('mf-force-graph')!.hasAttribute('inert')).toBe(true)
    expect($('mf-lookup-overlay')!.active).toBe(true)
    pending.splice(0).forEach(go => go())
    await flush()
    expect($('mf-force-graph')!.hasAttribute('inert')).toBe(false)
    expect($('mf-lookup-overlay')!.active).toBe(false)
  })

  // Rule: the picker beside the word is not focusable while the graph is locked:
  // the graph gets no reach for it then. The search box's picker stays usable.
  it('gives the graph no reach for its picker while locked, and the search box keeps its picker working', async () => {
    const pending: Array<() => void> = []
    vi.mocked(lookupWord).mockImplementation(w => w === 'fire'
      ? Promise.resolve(word('fire', ['blaze', 'flame']))
      : new Promise(r => pending.push(() => r(word(w, [])))))
    await mount()
    await search(el, 'fire')
    await flush()
    expect($('mf-force-graph')!.hasAttribute('inert')).toBe(true) // reached the state: locked
    expect($('mf-force-graph')!.pickerReach).toBeNull()
    const bar = $('mf-search-bar')!
    const rings = () => [...bar.shadowRoot!.querySelector('mf-reach-picker')!.shadowRoot!.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    rings()[0].click()
    await flush()
    expect((el as any).reach).toBe(1)
    expect($('mf-force-graph')!.pickerReach).toBeNull()
    pending.splice(0).forEach(go => go())
    await flush()
    expect($('mf-force-graph')!.hasAttribute('inert')).toBe(false)
    expect($('mf-force-graph')!.pickerReach).toBe(1) // the twin: unlocked, it gets the reach
  })

  // Rule: the overlay docks into the Activity button, and its arrival marks that button.
  it('docks into the Activity button and makes it beckon', async () => {
    vi.mocked(lookupWord).mockImplementation(async w => word(w, []))
    await mount()
    const panel = $('mf-progress-panel')!
    const overlay = $('mf-lookup-overlay')!
    expect(overlay.dockTarget()).toEqual(panel.toggleRect())
    overlay.dispatchEvent(new CustomEvent('mf-lookup-docked', { bubbles: true, composed: true }))
    await settle(el)
    expect(panel.hasAttribute('beckoning')).toBe(true)
  })
})

// Rule: the browse graph is the mf-force-graph element, fed the app's graph data,
// aimed at the source word, and a failure of its own reaches the error banner.
describe('MfApp browse graph', () => {
  let el: MfApp

  async function start(): Promise<void> {
    el = new MfApp()
    document.body.appendChild(el)
    await el.updateComplete
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
    vi.mocked(lookupWord).mockResolvedValue(mockResult)
    vi.mocked(streamForest).mockImplementation(() => new Promise(() => {}))
    await search(el, 'fire')
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
  }

  afterEach(() => {
    el.remove()
    vi.restoreAllMocks()
  })

  // A module that fails to load is in mf-app.graph-failed.test.ts: a module
  // loads once per file, so only a file of its own can make it fail.

  it('feeds the graph the lookup, aims the camera at the source, and hears its events', async () => {
    await start()
    const graph = el.shadowRoot!.querySelector('mf-force-graph') as HTMLElement & { focused: string[]; graphData: GraphData }
    expect(graph).not.toBeNull()
    expect(graph.graphData.nodes.map(n => n.word)).toContain('blaze')
    expect(graph.focused).toContain(graph.graphData.nodes.find(n => n.relationType === 'central')!.id)
    // A select makes the word the one Re-Centre offers.
    const offered = () => (graph as unknown as { homeCandidateId: string | null }).homeCandidateId
    expect(offered()).toBeNull()
    const blaze = graph.graphData.nodes.find(n => n.word === 'blaze')!
    graph.dispatchEvent(new CustomEvent('mf-node-select', { detail: blaze, bubbles: true, composed: true }))
    await settle(el)
    expect(offered()).toBe(blaze.id)
  })

  it('shows the error banner, naming the way out, when the graph cannot start', async () => {
    await start()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    el.shadowRoot!.querySelector('mf-force-graph')!.dispatchEvent(new CustomEvent('mf-graph-error', {
      detail: { error: new Error('wasm missing') }, bubbles: true, composed: true,
    }))
    await el.updateComplete
    expect(el.shadowRoot!.querySelector('mf-error-banner')?.message).toBe('graph-load-failed')
    expect(error).toHaveBeenCalled()
  })
})

// Rule: the reach picker's words are plain: no jargon such as hops, levels or
// depth, and the graph's key help names the rings beside a clicked word.
describe('Reach-Picker-Reads-Plainly', () => {
  const bundle = new FluentBundle('en-GB', { useIsolating: false })
  bundle.addResource(new FluentResource(ftl))
  const say = (id: string) => bundle.formatPattern(bundle.getMessage(id)!.value!)

  it('uses the approved words, with no jargon in them or in the key help', () => {
    expect(['reach-label', 'reach-close', 'reach-neighbours', 'reach-further'].map(say))
      .toEqual(['How far to reach', 'Close words', 'Their neighbours', 'One step further'])
    for (const id of ['reach-label', 'reach-close', 'reach-neighbours', 'reach-further', 'graph-keys']) {
      expect(say(id), id).not.toMatch(/\b(hops?|levels?|depth|radius|degrees?)\b/i)
    }
  })

  it('describes both controls beside a clicked word in the key help', () => {
    const keys = say('graph-keys')
    expect(keys).toMatch(/crown/i)
    expect(keys).toMatch(/\brings\b[^.]*how far to reach/i)
  })
})

// Rule: the button that makes a word the home star reads as choosing a home,
// never as moving the view back. Its label avoids "centre" and shares no word
// with the Return button, and its failure and undo messages name the same thing.
describe('Home-Star-Reads-Apart-From-Return', () => {
  const bundle = new FluentBundle('en-GB', { useIsolating: false })
  bundle.addResource(new FluentResource(ftl))
  const say = (id: string) => bundle.formatPattern(bundle.getMessage(id)!.value!, { word: 'blaze' })
  const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z]+/).filter(w => w && w !== 'blaze'))

  it('names the home star in plain words, apart from Return, in the button and both of its messages', () => {
    expect(say('home-make')).toBe('Make blaze the home star')
    expect(say('recentre-failed')).toBe('Couldn’t make “blaze” the home star. Try again in a moment.')
    expect(say('undo-recentred')).toBe('blaze is now the home star')
    const back = words(say('graph-return'))
    expect([...words(say('home-make'))].filter(w => back.has(w))).toEqual([])
    for (const id of ['home-make', 'recentre-failed', 'undo-recentred']) {
      expect(say(id), id).not.toMatch(/cent(re|er)|return|back/i)
      expect(say(id), id).toMatch(/\bhome star\b/i)
    }
  })

  it('the old Build around button has no string left behind', () => {
    expect(bundle.getMessage('recentre-button')).toBeUndefined()
  })
})

describe('MfApp reach', () => {
  let el: MfApp
  let fakeHistory: ReturnType<typeof installFakeHistory>

  const syn = (w: string, synonyms: string[], rel: { hypernyms?: string[]; hyponyms?: string[] } = {}): LookupResult => ({
    word: w,
    senses: [{
      synset_id: `${w}-s`, pos: 'noun', definition: w,
      synonyms: synonyms.map(x => ({ word: x, synset_id: `${x}-s` })),
      relations: {
        hypernyms: (rel.hypernyms ?? []).map(x => ({ word: x, synset_id: `${x}-s` })),
        hyponyms: (rel.hyponyms ?? []).map(x => ({ word: x, synset_id: `${x}-s` })),
        similar: [], antonyms: [],
      },
    }],
  })
  const range = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i + 1}`)
  // fire -> blaze, flame (level 1) -> b1-b3 in full, b4-b8 ghosts, f1, f2 (level 2) -> b1a, b1b ... (level 3).
  const dict: Record<string, LookupResult> = {
    fire: syn('fire', ['blaze', 'flame'], { hypernyms: ['heat'], hyponyms: ['bonfire'] }),
    blaze: syn('blaze', range('b', 9)),
    flame: syn('flame', ['f1', 'f2']),
    b1: syn('b1', ['b1a', 'b1b']), b2: syn('b2', ['b2a', 'b2b']), b3: syn('b3', ['b3a', 'b3b', 'b3c', 'b3d', 'b3e']),
    f1: syn('f1', ['f1a', 'f1b']), f2: syn('f2', ['f2a', 'f2b']),
    b4: syn('b4', ['c1']), c1: syn('c1', ['c1a']),
  }
  const lookup = (w: string) => Promise.resolve(dict[w] ?? syn(w, []))
  const lookups = lookupsFrom(lookup)
  // Every word asked for, one at a time or in a batch.
  const lookedUp = () => [...vi.mocked(lookupWord).mock.calls.map(c => c[0]), ...vi.mocked(lookupWords).mock.calls.flatMap(c => c[0])]
  const clearLookups = () => { vi.mocked(lookupWord).mockClear(); vi.mocked(lookupWords).mockClear() }
  const ids = () => ((el as any).graphData.nodes as Array<{ id: string }>).map(n => n.id)
  // Glimpses reach graphData in batches while others are in flight; the merged graph is current at once.
  const merged = () => ((el as any).thesaurusGraph.nodes as Array<{ id: string }>).map(n => n.id)
  const flush = async () => { for (let i = 0; i < 6; i++) await settle(el) }
  const reachState = () => (el as any).reach as number

  async function mount(): Promise<void> {
    el = new MfApp()
    document.body.appendChild(el)
    await settle(el)
  }
  async function mountAndSearch(reach?: number): Promise<void> {
    if (reach !== undefined) localStorage.setItem('mf-reach', String(reach))
    await mount()
    await search(el, 'fire')
    await flush()
  }

  beforeEach(() => {
    history.replaceState(null, '', '#')
    localStorage.removeItem('mf-reach')
    fakeHistory = installFakeHistory()
    vi.mocked(lookupWord).mockReset()
    vi.mocked(lookupWord).mockImplementation(lookup)
    vi.mocked(lookupWords).mockReset()
    vi.mocked(lookupWords).mockImplementation(lookups) // the same dictionary as lookupWord
  })

  afterEach(() => {
    document.body.removeChild(el)
    fakeHistory.restore()
    vi.restoreAllMocks()
    localStorage.removeItem('mf-reach')
    history.replaceState(null, '', '#')
  })

  // Rule: a word is looked up only while its level is below the reach.
  it('looks up nothing past the searched word at reach 1', async () => {
    await mountAndSearch(1)
    expect(reachState()).toBe(1)
    expect(ids()).toContain('blaze') // reached the search's own words
    expect(lookedUp()).toEqual(['fire'])
    expect(ids()).not.toContain('b1')
  })

  it('looks up the search words, and not their synonyms, at reach 2', async () => {
    await mountAndSearch(2)
    expect(reachState()).toBe(2)
    expect(lookedUp().sort()).toEqual(['blaze', 'fire', 'flame'])
    expect(ids()).toEqual(expect.arrayContaining(['b1', 'b3', 'f1']))
    expect(ids()).not.toContain('b1a')
  })

  it('looks up the full level-2 words, but no ghost and no level-3 word, at reach 3', async () => {
    await mountAndSearch(3)
    expect(reachState()).toBe(3)
    expect(lookedUp().sort()).toEqual(['b1', 'b2', 'b3', 'blaze', 'f1', 'f2', 'fire', 'flame'])
    expect(ids()).toEqual(expect.arrayContaining(['b1a', 'f2b'])) // what level 2 added
    expect(ids()).not.toContain('b4a')
  })

  // Rule: a word on the graph is never removed or redrawn by a change of reach.
  it('lowering the reach leaves every word on the graph as it was', async () => {
    await mountAndSearch(3)
    const before = (el as any).graphData.nodes as unknown[]
    expect(before.length).toBeGreaterThan(15) // the level-3 words are there
    el.setReach(1)
    await flush()
    const after = (el as any).graphData.nodes as unknown[]
    expect(after).toEqual(before)
    after.forEach((n, i) => expect(n).toBe(before[i])) // the same objects, so no redraw
  })

  it('raising the reach keeps every word already on the graph and adds the new ones', async () => {
    await mountAndSearch(2)
    const before = (el as any).graphData.nodes as unknown[]
    const beforeIds = ids()
    el.setReach(3)
    await flush()
    const after = (el as any).graphData.nodes as unknown[]
    expect(ids()).toEqual(expect.arrayContaining(['b1a'])) // reached the raised state
    expect(ids().slice(0, beforeIds.length)).toEqual(beforeIds)
    before.forEach((n, i) => expect(after[i]).toBe(n))
  })

  // Rule: a raised reach looks up each newly reachable word once, and no word is ever looked up twice.
  it('raising the reach looks up each newly reachable word once', async () => {
    await mountAndSearch(1)
    expect(lookedUp()).toEqual(['fire'])
    el.setReach(2)
    await flush()
    expect(lookedUp().sort()).toEqual(['blaze', 'fire', 'flame'])
    el.setReach(3)
    await flush()
    expect(lookedUp().sort()).toEqual(['b1', 'b2', 'b3', 'blaze', 'f1', 'f2', 'fire', 'flame'])
    el.setReach(1)
    el.setReach(3)
    el.setReach(2)
    el.setReach(3)
    await flush()
    expect(lookedUp()).toHaveLength(new Set(lookedUp()).size)
    expect(lookedUp()).toHaveLength(8)
  })

  // Rule: lowering the reach mid-search starts nothing past the new limit and lets in-flight lookups merge.
  describe('lowering mid-search', () => {
    let pending: Array<() => void>
    beforeEach(async () => {
      pending = []
      // The level-2 words go in one batch, which hangs until released.
      vi.mocked(lookupWords).mockImplementation(words => words.includes('b1')
        ? new Promise(r => pending.push(() => void lookups(words).then(r)))
        : lookups(words))
      await mountAndSearch(3)
      expect(pending).toHaveLength(1) // reached the state: the level-2 batch is in flight
    })

    it('starts no new lookup once the reach drops, and the batch in flight still merges', async () => {
      const asked = lookedUp().length
      el.setReach(2)
      pending.forEach(go => go())
      await flush()
      expect(lookedUp()).toHaveLength(asked)
      expect(ids()).toEqual(expect.arrayContaining(['b1a', 'b3b', 'f1a'])) // in flight, so merged
    })

    it('merges the batch and starts nothing more when the reach stays at 3', async () => {
      pending.forEach(go => go())
      await flush()
      expect(ids()).toEqual(expect.arrayContaining(['b1a', 'f2b']))
      expect(lookedUp()).toHaveLength(8) // level-3 words are past the reach
    })
  })

  // Rule: a wave is fetched in one request per MAX_LOOKUP_WORDS words, with at most 2 requests in flight.
  describe('one request per wave', () => {
    let pending: Array<{ words: string[]; go: () => void }>
    const huge = range('w', 79)
    const waves = () => vi.mocked(lookupWords).mock.calls.map(c => c[0])

    beforeEach(async () => {
      pending = []
      vi.mocked(lookupWord).mockImplementation(w => w === 'huge' ? Promise.resolve(syn('huge', huge)) : lookup(w))
      vi.mocked(lookupWords).mockImplementation(words => new Promise(r => {
        pending.push({ words, go: () => r({ results: words.map(w => syn(w, [`${w}x`])), missing: [] }) })
      }))
      await mount()
      await search(el, 'huge')
      await flush()
    })

    it('fetches a search\'s nearby words in one request, and no word in a request of its own', async () => {
      // Two full requests start together; the last 19 words wait for one to land.
      expect(waves().map(w => w.length)).toEqual([MAX_LOOKUP_WORDS, MAX_LOOKUP_WORDS])
      expect(vi.mocked(lookupWord).mock.calls).toEqual([['huge']])
      expect(waves().flat()).toEqual(huge.slice(0, 2 * MAX_LOOKUP_WORDS))
    })

    it('sends the rest in a further request once one lands', async () => {
      pending[0].go()
      await flush()
      expect(waves().map(w => w.length)).toEqual([MAX_LOOKUP_WORDS, MAX_LOOKUP_WORDS, 19])
      expect(waves()[2]).toEqual(huge.slice(2 * MAX_LOOKUP_WORDS))
    })

    it('does not hold a new search behind requests still in flight for the old one', async () => {
      vi.mocked(lookupWord).mockImplementation(w => w === 'water' ? Promise.resolve(syn('water', ['aqua'])) : lookup(w))
      await search(el, 'water')
      await flush()
      expect(waves().at(-1)).toEqual(['aqua'])
    })

    it('starts no further request once the reach drops, and both in flight still merge', async () => {
      el.setReach(1)
      pending.forEach(p => p.go())
      await flush()
      expect(waves()).toHaveLength(2)
      expect(merged()).toEqual(expect.arrayContaining(['w1x', 'w60x']))
      expect(merged()).not.toContain('w61x')
    })
  })

  // Rule: a click's words are level 1, so they are looked up at reach 2 and 3 even if the search owed them at level 2.
  it('looks up the words a click opens once the reach is 2, and not at reach 1', async () => {
    await mountAndSearch(1)
    expect(lookedUp()).toEqual(['fire'])
    await select(el, 'blaze')
    await flush()
    expect(ids()).toContain('b9') // the click opened blaze
    expect(lookedUp()).toEqual(['fire', 'blaze'])
    document.body.removeChild(el)
    clearLookups()
    await mountAndSearch(2)
    await select(el, 'blaze')
    await flush()
    expect(lookedUp()).toEqual(expect.arrayContaining(['b1', 'b4', 'b9']))
  })

  // Rule: the reach survives a new search and a reload, and a stored value outside 1 to 3 reads as 2.
  it('keeps the reach across a new search', async () => {
    await mountAndSearch(2)
    el.setReach(3)
    await flush()
    clearLookups()
    await search(el, 'fire')
    await flush()
    expect(reachState()).toBe(3)
    expect(lookedUp()).toContain('b1') // a level-2 word, looked up only at reach 3
  })

  it('stores the reach, and a fresh app reads it back', async () => {
    await mountAndSearch(2)
    el.setReach(3)
    expect(localStorage.getItem('mf-reach')).toBe('3')
    document.body.removeChild(el)
    await mount()
    expect(reachState()).toBe(3)
  })

  it('reads a stored value outside 1 to 3 as 2', async () => {
    for (const bad of ['0', '4', 'x']) {
      localStorage.setItem('mf-reach', bad)
      await mount()
      expect(reachState()).toBe(2)
      document.body.removeChild(el)
    }
    localStorage.setItem('mf-reach', '1')
    await mount()
    expect(reachState()).toBe(1) // the same loop's valid twin
  })

  // Rule: both pickers always show the reach mf-app holds, after a change from either one.
  it('shows the reach it holds in both pickers, after a change from either', async () => {
    await mountAndSearch(2)
    const graph = el.shadowRoot!.querySelector('mf-force-graph') as HTMLElement & { pickerReach: number | null }
    const bar = el.shadowRoot!.querySelector('mf-search-bar')!
    const barPicker = () => bar.shadowRoot!.querySelector('mf-reach-picker') as HTMLElement & { reach: number; updateComplete: Promise<boolean> }
    const shown = async () => {
      await barPicker().updateComplete
      const checked = [...barPicker().shadowRoot!.querySelectorAll('[role="radio"]')].findIndex(r => r.getAttribute('aria-checked') === 'true') + 1
      return { held: reachState(), bar: checked, graph: graph.pickerReach }
    }
    expect(await shown()).toEqual({ held: 2, bar: 2, graph: 2 })
    // From the search box's rings.
    barPicker().shadowRoot!.querySelectorAll<HTMLButtonElement>('[role="radio"]')[2].click()
    await flush()
    expect(await shown()).toEqual({ held: 3, bar: 3, graph: 3 })
    // From the rings beside the word, which sit inside the graph.
    graph.dispatchEvent(new CustomEvent('mf-reach-change', { detail: { reach: 1 }, bubbles: true, composed: true }))
    await flush()
    expect(await shown()).toEqual({ held: 1, bar: 1, graph: 1 })
  })

  it('handles the mf-reach-change event: sets, stores, logs and refills the queue', async () => {
    await mountAndSearch(1)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    el.dispatchEvent(new CustomEvent('mf-reach-change', { detail: { reach: 2 } }))
    await flush()
    expect(reachState()).toBe(2)
    expect(localStorage.getItem('mf-reach')).toBe('2')
    expect(info.mock.calls.some(c => String(c[0]).includes('[mf-app] reach'))).toBe(true)
    expect(lookedUp()).toEqual(expect.arrayContaining(['blaze', 'flame']))
  })

  // Rule: a view restored by Back brings its own queue, so a later raise reaches that view's words.
  it('restores a view with its queue of unlooked-up words', async () => {
    await mountAndSearch(2)
    await search(el, 'water')
    await flush()
    history.back()
    await flush()
    expect(ids()).toContain('b1')
    clearLookups()
    el.setReach(3)
    await flush()
    expect(lookedUp().sort()).toEqual(['b1', 'b2', 'b3', 'f1', 'f2'])
  })

  // Rule: once an origin's level-2 glimpses have added the cap's worth of words, its other level-2 words wait.
  // A wave is fetched as one request, so the cap is checked as each wave is gathered.
  describe('third-level cap', () => {
    async function start(cap: number, added = 0): Promise<void> {
      localStorage.setItem('mf-reach', '2')
      await mount()
      ;(el as any).thirdLevelCap = cap
      await search(el, 'fire')
      await flush()
      ;(el as any).thirdLevelAdded = new Map(added ? [['fire', added]] : [])
      clearLookups()
    }

    it('counts what a level-2 batch added, ghosts included, against its origin', async () => {
      await start(1000)
      const before = merged().length
      el.setReach(3)
      await flush()
      const grown = merged().length - before
      expect(grown).toBeGreaterThan(10) // reached the state: the level-2 words landed
      expect((el as any).thirdLevelAdded.get('fire')).toBe(grown)
    })

    it('holds back the level-2 words of an origin that has added the cap', async () => {
      await start(2, 2)
      el.setReach(3)
      await flush()
      expect(lookedUp()).toEqual([])
    })

    // Room for the five level-2 words is 5 x 8 words (what each could add) beyond the 2 already counted.
    it('looks up the level-2 words while the origin has room for all of them', async () => {
      await start(42, 2)
      el.setReach(3)
      await flush()
      expect(lookedUp().sort()).toEqual(['b1', 'b2', 'b3', 'f1', 'f2'])
    })

    // Rule: an origin's level-2 lookups never add more words than the cap, whatever the wave size.
    describe('a wave of many level-2 words', () => {
      // fire -> pa, pb, pc -> three full words each (pa1..pc3), each of which adds 8 words (3 full, 5 ghosts).
      const parents = ['pa', 'pb', 'pc']
      const level2 = parents.flatMap(p => range(p, 3))
      const wide: Record<string, LookupResult> = {
        fire: syn('fire', parents),
        ...Object.fromEntries(parents.map(p => [p, syn(p, [...range(p, 3), ...range(`${p}g`, 5)])])),
        ...Object.fromEntries(level2.map(w => [w, syn(w, range(`${w}x`, 8))])),
      }
      const level2Asked = () => lookedUp().filter(w => level2.includes(w))

      async function startWide(cap: number): Promise<void> {
        const own = (w: string) => Promise.resolve(wide[w] ?? syn(w, []))
        vi.mocked(lookupWord).mockImplementation(own)
        vi.mocked(lookupWords).mockImplementation(lookupsFrom(own))
        await start(cap)
        const before = merged().length
        el.setReach(3)
        await flush()
        expect(level2Asked().length).toBeGreaterThan(0) // reached the state: level-2 words were looked up
        ;(el as any).grown = merged().length - before
      }

      it('looks up only as many as could fill the cap, and adds no more than the cap', async () => {
        await startWide(16)
        expect(level2.length).toBeGreaterThan(16 / 8)
        expect((el as any).grown).toBeLessThanOrEqual(16)
        expect((el as any).thirdLevelAdded.get('fire')).toBeLessThanOrEqual(16)
        expect(level2Asked()).toHaveLength(2)
      })

      it('counts the words of a wave still in flight at the most they could add', async () => {
        const own = (w: string) => Promise.resolve(wide[w] ?? syn(w, []))
        const held: Array<() => void> = []
        vi.mocked(lookupWord).mockImplementation(own)
        vi.mocked(lookupWords).mockImplementation(words => words.some(w => level2.includes(w))
          ? new Promise(r => held.push(() => r({ results: words.map(w => wide[w]), missing: [] })))
          : lookupsFrom(own)(words))
        await start(16)
        el.setReach(3)
        await flush()
        expect(level2Asked()).toHaveLength(2) // reached the state: a wave is in flight
        ;(el as any).pumpGlimpses() // something else wakes the queue meanwhile
        await flush()
        expect(level2Asked()).toHaveLength(2)
        held.forEach(go => go())
        await flush()
        expect(level2Asked()).toHaveLength(2) // the 16 words that landed filled the cap
      })

      it('looks up every one when the cap is larger than they could add together', async () => {
        await startWide(1000)
        expect(level2Asked().sort()).toEqual([...level2].sort())
        expect((el as any).grown).toBe(level2.length * 8)
      })
    })

    it('starts a new search with an empty count', async () => {
      await start(40, 40)
      await search(el, 'fire')
      await flush()
      clearLookups()
      el.setReach(3)
      await flush()
      expect(lookedUp().sort()).toEqual(['b1', 'b2', 'b3', 'f1', 'f2']) // level-2 lookups start again
    })

    it('brings the count back with a restored view', async () => {
      await start(2, 2)
      await search(el, 'water')
      await flush()
      clearLookups()
      history.back()
      await flush()
      expect(ids()).toContain('b1')
      el.setReach(3)
      await flush()
      expect(lookedUp().filter(w => /^[bf]\d$/.test(w))).toEqual([]) // fire's level-2 words are still held back
    })

    it('counts per origin: a click starts its own count', async () => {
      await start(2, 2)
      el.setReach(3)
      await flush()
      expect(lookedUp()).toEqual([]) // the search's origin is capped
      el.shadowRoot!.querySelector('mf-force-graph')!.dispatchEvent(new CustomEvent('mf-node-select', {
        detail: (el as any).thesaurusGraph.nodes.find((n: any) => n.id === 'b4'), bubbles: true, composed: true,
      }))
      await flush()
      expect(lookedUp()).toEqual(expect.arrayContaining(['c1', 'c1a'])) // c1a is level 2 under the click
      expect(lookedUp().filter(w => /^[bf]\d$/.test(w))).toEqual(['b4'])
    })
  })
})

describe('MfApp copy link', () => {
  let el: MfApp
  let writeText: ReturnType<typeof vi.fn>
  const button = () => el.shadowRoot!.querySelector<HTMLButtonElement>('button.link-button')
  const toastShow = () => vi.spyOn(el.shadowRoot!.querySelector('mf-toast')!, 'show')

  /** Phones are a coarse pointer; navigator.share exists only where the test says. */
  function device({ coarse = false, share }: { coarse?: boolean; share?: (data: ShareData) => Promise<void> } = {}): void {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: coarse && q.includes('coarse'), addEventListener: () => {}, removeEventListener: () => {} }))
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true })
  }

  beforeEach(async () => {
    window.location.hash = ''
    writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true })
    device()
    el = new MfApp()
    document.body.appendChild(el)
    await el.updateComplete
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
    useLookups({ fire: mockResult, blaze: blazeLookup })
  })

  afterEach(() => {
    el.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    delete (navigator as { clipboard?: unknown }).clipboard
    delete (navigator as { share?: unknown }).share
    window.location.hash = ''
  })

  // Rule: the control is there only while a graph that a link can rebuild is on screen.
  it('shows no control before a graph is on screen, and a named button once it is', async () => {
    expect((el as any).appState).toBe('idle')
    expect(button()).toBeNull()
    vi.mocked(lookupWord).mockRejectedValueOnce(new Error('offline'))
    await search(el, 'fire')
    expect((el as any).appState).toBe('error')
    expect(button()).toBeNull()

    await search(el, 'fire')
    expect((el as any).appState).toBe('ready')
    expect(button()).not.toBeNull()
    expect(button()!.type).toBe('button')
    expect(button()!.textContent!.trim()).toBe('link-copy')
    // It sits with the search box.
    expect(button()!.closest('.search-container')).not.toBeNull()
  })

  // Rule: a press copies the very link that rebuilds the graph on screen, and says so.
  it('copies exactly currentLinkUrl() and confirms it in a toast', async () => {
    await search(el, 'fire')
    await select(el, 'blaze')
    const url = el.currentLinkUrl()
    // Not a bare search: the opened word is in the link.
    expect(url).toMatch(/#\/word\/fire\?open=blaze$/)
    const shown = toastShow()
    button()!.click()
    await settle(el)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(url)
    expect(shown).toHaveBeenCalledTimes(1)
    expect(shown).toHaveBeenCalledWith('link-copied', 5000, 'status')
  })

  // Rule: when the link cannot hold every opened word, the visitor is told how many it brings back.
  it('says the link brings back only the first 50 words when it had to leave some out', async () => {
    const { getString } = await import('@/lib/strings')
    await search(el, 'fire')
    const opened = Array.from({ length: 51 }, (_, i) => `word${i}`)
    ;(el as any).expanded = new Map([['fire', mockResult], ...opened.map(w => [w, { word: w, senses: [] }] as const)])
    const url = el.currentLinkUrl()
    expect(decodeURIComponent(url.split('open=')[1]).split(',')).toEqual(opened.slice(0, 50))
    const shown = toastShow()
    button()!.click()
    await settle(el)
    expect(writeText).toHaveBeenCalledWith(url)
    expect(getString).toHaveBeenCalledWith('link-copied-partial', { count: 50 })
    expect(shown).toHaveBeenCalledWith('link-copied-partial', 5000, 'status')
    expect(shown).not.toHaveBeenCalledWith('link-copied', 5000, 'status')
  })

  // Rule: any failure to copy is announced as an alert that names a way to get the link by hand.
  it.each([
    ['the browser refuses the copy', () => writeText.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))],
    ['the page cannot reach the clipboard', () => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })],
  ])('shows the copy-failed alert when %s', async (_case, fail) => {
    await search(el, 'fire')
    expect(button()).not.toBeNull()
    fail()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const shown = toastShow()
    button()!.click()
    await settle(el)
    expect(shown).toHaveBeenCalledTimes(1)
    expect(shown).toHaveBeenCalledWith('link-copy-failed', 5000, 'alert')
    expect(warn).toHaveBeenCalledWith('[mf-app] could not copy the link', expect.anything())
  })

  // Rule: a press while a copy is still under way starts nothing; a press after it ends copies again.
  it('takes no second press while a copy is under way, and copies again once it ends', async () => {
    await search(el, 'fire')
    let finish: () => void = () => {}
    writeText.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    expect(button()!.getAttribute('aria-disabled')).toBe('false')
    button()!.click()
    await settle(el)
    expect(button()!.getAttribute('aria-disabled')).toBe('true')
    button()!.click()
    await settle(el)
    expect(writeText).toHaveBeenCalledTimes(1)

    finish()
    await settle(el)
    expect(button()!.getAttribute('aria-disabled')).toBe('false')
    const shown = toastShow()
    button()!.click()
    await settle(el)
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(shown).toHaveBeenCalledWith('link-copied', 5000, 'status')
  })

  // Rule: on a touch phone that can share, the link goes to the share sheet and
  // never the clipboard; any other device copies it, whether or not it can share.
  it.each([
    { coarse: true, canShare: true, shares: true },
    { coarse: false, canShare: true, shares: false },
    { coarse: true, canShare: false, shares: false },
  ])('coarse pointer $coarse, share sheet $canShare: shares $shares', async ({ coarse, canShare, shares }) => {
    const share = vi.fn().mockResolvedValue(undefined)
    device({ coarse, share: canShare ? share : undefined })
    await search(el, 'fire')
    await select(el, 'blaze')
    const url = el.currentLinkUrl()
    expect(url).toContain('open=blaze')
    expect(button()!.textContent!.trim()).toBe(shares ? 'link-share' : 'link-copy')
    const shown = toastShow()
    button()!.click()
    await settle(el)
    if (shares) {
      expect(share).toHaveBeenCalledWith({ url })
      expect(writeText).not.toHaveBeenCalled()
      // The share sheet is the confirmation; a full link needs no note.
      expect(shown).not.toHaveBeenCalled()
    } else {
      expect(share).not.toHaveBeenCalled()
      expect(writeText).toHaveBeenCalledWith(url)
    }
  })

  // Rule: closing the share sheet is the visitor's choice, so the page says nothing and copies nothing.
  it('shows nothing when the visitor closes the share sheet', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('Share canceled', 'AbortError'))
    device({ coarse: true, share })
    await search(el, 'fire')
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const shown = toastShow()
    button()!.click()
    await settle(el)
    expect(share).toHaveBeenCalledTimes(1)
    expect(debug).toHaveBeenCalled()
    expect(shown).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
    expect(button()!.getAttribute('aria-disabled')).toBe('false')
  })

  // Rule: if the share sheet cannot open, the visitor still gets the link, copied.
  it('copies the link instead when the share sheet fails to open', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('no gesture', 'NotAllowedError'))
    device({ coarse: true, share })
    await search(el, 'fire')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const shown = toastShow()
    button()!.click()
    await settle(el)
    expect(share).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalled()
    expect(writeText).toHaveBeenCalledWith(el.currentLinkUrl())
    expect(shown).toHaveBeenCalledWith('link-copied', 5000, 'status')
  })

  // Rule: a shared link that leaves out opened words says how many it brings back, as a copied one does.
  it('notes the 50-word limit after sharing a link that had to leave words out', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    device({ coarse: true, share })
    await search(el, 'fire')
    ;(el as any).expanded = new Map([['fire', mockResult], ...Array.from({ length: 51 }, (_, i) => [`w${i}`, { word: `w${i}`, senses: [] }] as const)])
    const shown = toastShow()
    button()!.click()
    await settle(el)
    expect(share).toHaveBeenCalledWith({ url: el.currentLinkUrl() })
    expect(shown).toHaveBeenCalledWith('link-shared-partial', 5000, 'status')
  })

  // Rule: the control can be reached and seen by keyboard, is big enough to tap,
  // moves only for visitors who allow motion, and takes its colours from the tokens.
  it('has a visible focus ring, a 44px target, guarded motion and token colours', () => {
    const css = (MfApp.styles as { cssText: string }).cssText.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...css.matchAll(/([^{}]*\.link-button[^{}]*)\{([^}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] }))
    const rule = (sel: string) => rules.find(r => r.sel === sel)?.body ?? ''
    expect(rule('.link-button:focus-visible')).toMatch(/outline:\s*2px solid var\(--colour-accent-gold\)/)
    expect(rule('.link-button')).toMatch(/min-inline-size:\s*2\.75rem/)
    expect(rule('.link-button')).toMatch(/block-size:\s*2\.75rem/)
    for (const r of rules) expect(r.body, r.sel).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)
    const guard = css.match(/@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.link-button\s*\{[^}]*\}/)?.[0] ?? ''
    expect(guard).toMatch(/transition:/)
    const moving = rules.filter(r => /transition|animation/.test(r.body))
    expect(moving).toHaveLength(1)
    expect(guard).toContain(moving[0].body.trim())
  })
})

// Rule: everything the link control says is plain words a visitor knows, with
// no technical terms, and the failure names a way to get the link by hand.
describe('Link-Control-Speaks-Plainly', () => {
  const bundle = new FluentBundle('en-GB', { useIsolating: false })
  bundle.addResource(new FluentResource(ftl))
  const say = (id: string) => bundle.formatPattern(bundle.getMessage(id)!.value!, { count: 50 })
  const ids = ['link-copy', 'link-share', 'link-copied', 'link-copied-partial', 'link-shared-partial', 'link-copy-failed']

  it('words each message as agreed', () => {
    expect(say('link-copy')).toBe('Copy link')
    expect(say('link-share')).toBe('Share link')
    expect(say('link-copied')).toBe('Link copied.')
    expect(say('link-copied-partial')).toBe('Link copied. It brings back the first 50 words you opened.')
    expect(say('link-shared-partial')).toBe('This link brings back the first 50 words you opened.')
    expect(say('link-copy-failed')).toBe('Couldn’t copy the link. Copy it from the address bar instead.')
  })

  it('uses no technical terms', () => {
    for (const id of ids) {
      expect(say(id), id).not.toMatch(/\b(url|uri|clipboard|hash|deep|node|graph|recipe|truncat|lexeme|synset|api)\w*/i)
    }
  })
})
