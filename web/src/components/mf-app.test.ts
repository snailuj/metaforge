import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { LookupResult } from '@/types/api'

// Mock 3D dependencies that require WebGL (unavailable in happy-dom).
// ForceGraph3D is a curried factory: ForceGraph3D(opts)(container) → instance with chainable methods.
// graphData() with no argument is the library's getter: it reports arrays, never a function.
const chainable: unknown = new Proxy({}, {
  get: (_t, prop) => prop === 'graphData'
    ? (data?: unknown) => (data === undefined ? { nodes: [], links: [] } : chainable)
    : () => chainable,
})
vi.mock('3d-force-graph', () => ({ default: () => () => chainable }))

// Mock the API client module
vi.mock('@/api/client', () => ({
  lookupWord: vi.fn(),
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
    constructor(public kind: string, public status: number, public retryAfterSeconds: number | null = null) {
      super(kind)
      this.name = 'ForestError'
    }
  },
}))

// Timers are no-ops unless the timing flag is on; record what would be timed.
const timerStops: Array<{ label: string; details: unknown }> = []
vi.mock('@/lib/timing', () => ({
  startTimer: (label: string) => (details?: unknown) => { timerStops.push({ label, details }) },
}))

// The canvas graph's module, loaded only when the renderer switch is on. A stub
// element stands in, so these tests need no layout or canvas.
const canvasGraphLoads = vi.hoisted(() => ({ count: 0 }))
vi.mock('./mf-canvas-graph', () => {
  canvasGraphLoads.count++
  class StubCanvasGraph extends HTMLElement {
    focused: string[] = []
    updateComplete = Promise.resolve(true)
    focusNode(id: string) { this.focused.push(id); return true }
  }
  if (!customElements.get('mf-canvas-graph')) customElements.define('mf-canvas-graph', StubCanvasGraph)
  return { MfCanvasGraph: StubCanvasGraph }
})

// Mock the strings module
vi.mock('@/lib/strings', () => ({
  initStrings: vi.fn().mockResolvedValue(undefined),
  getString: vi.fn((id: string, args?: Record<string, string | number>) => {
    if (id === 'results-word-not-found' && args?.word) return `Not found: ${args.word}`
    if (id === 'error-generic') return 'Something went wrong'
    return id
  }),
}))

import { MfApp } from './mf-app'
import { lookupWord, fetchForest, fetchSavedForests, streamForest, type ForestStreamEvent } from '@/api/client'
import type { ForestResponse } from '@/types/api'
import type { GraphData } from '@/graph/types'
import patienceFixture from '@/fixtures/forest-patience.json'
import { pathKey, pathTarget } from '@/graph/forest'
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

  // Rule: browse mode offers the source repository in a new tab, opened without an opener;
  // grade mode, which uses the bottom corners, does not show it.
  it('links to the source on GitHub in a new tab, in browse mode only', async () => {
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
    el.mode = 'grade'
    await el.updateComplete
    expect(link()).toBeNull()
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

/**
 * happy-dom's history.back()/forward() do nothing, so replay the entries the
 * app pushes and fire popstate the way a browser would.
 */
function installFakeHistory() {
  const realPush = history.pushState.bind(history)
  const realReplace = history.replaceState.bind(history)
  const entries: { state: unknown; url: string }[] = [{ state: history.state, url: location.hash || '#' }]
  let index = 0
  const go = (delta: number) => {
    const next = index + delta
    if (next < 0 || next >= entries.length) return
    index = next
    const { state, url } = entries[index]
    const hashBefore = location.hash
    realReplace(state, '', url)
    window.dispatchEvent(new PopStateEvent('popstate', { state }))
    if (location.hash !== hashBefore) window.dispatchEvent(new HashChangeEvent('hashchange'))
  }
  const spies = [
    vi.spyOn(history, 'pushState').mockImplementation((state, _t, url) => {
      entries.splice(index + 1)
      entries.push({ state, url: String(url) })
      index++
      realPush(state, '', url)
    }),
    vi.spyOn(history, 'replaceState').mockImplementation((state, _t, url) => {
      entries[index] = { state, url: url === undefined || url === null ? entries[index].url : String(url) }
      realReplace(state, '', url)
    }),
    vi.spyOn(history, 'back').mockImplementation(() => go(-1)),
    vi.spyOn(history, 'forward').mockImplementation(() => go(1)),
  ]
  return { entries, get index() { return index }, restore: () => spies.forEach(sp => sp.mockRestore()) }
}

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
  const recentreButton = () => el.shadowRoot!.querySelector('.recentre') as HTMLButtonElement | null
  const undoToast = () => el.shadowRoot!.querySelector('mf-undo-toast') as any

  async function recentre(): Promise<void> {
    recentreButton()!.click()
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
    expect(location.hash).toBe('#/word/blaze')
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
    expect(location.hash).toBe('#/word/fire')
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

  it('places the toast in the Re-Centre slot', () => {
    const css = (MfApp.styles as { cssText: string }).cssText
    const slot = /\.recentre,\s*mf-undo-toast\s*\{[^}]*top:\s*var\(--recentre-slot-top\)/
    expect(css).toMatch(slot)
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

  const nodes = () => (el as any).graphData.nodes as Array<{ id: string; ghost?: boolean; relationType: string }>
  const node = (id: string) => nodes().find(n => n.id === id)
  const graph = () => el.shadowRoot!.querySelector('mf-force-graph') as any
  const lookedUp = () => vi.mocked(lookupWord).mock.calls.map(c => c[0])

  async function flush(): Promise<void> {
    for (let i = 0; i < 5; i++) await settle(el)
  }

  async function click(id: string): Promise<void> {
    graph().dispatchEvent(new CustomEvent('mf-node-select', { detail: node(id), bubbles: true, composed: true }))
    await flush()
  }

  beforeEach(async () => {
    history.replaceState(null, '', '#')
    vi.mocked(lookupWord).mockReset()
    vi.mocked(lookupWord).mockImplementation(lookup)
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
    vi.mocked(lookupWord).mockClear()
    await search(el, 'fire')
    await flush()
    expect(lookedUp()).toEqual(['fire'])

    ;(el as any).showUnusual = true
    await flush()
    expect(lookedUp()).toEqual(expect.arrayContaining(['blaze', 'flame']))
  })

  it('runs at most 4 glimpse lookups at a time', async () => {
    const pending: Array<() => void> = []
    vi.mocked(lookupWord).mockImplementation(w => w === 'many'
      ? lookup('x').then(() => word('many', range('m', 10)))
      : new Promise(r => pending.push(() => r(word(w, [])))))
    await search(el, 'many')
    await flush()
    expect(pending).toHaveLength(4)
    pending.splice(0).forEach(go => go())
    await flush()
    expect(pending).toHaveLength(4)
  })

  // Rule: the graph is told it is loading exactly while the activity panel is busy,
  // so held words go free as the throbber stops.
  it('tells the graph it is loading until the last glimpse lands', async () => {
    const pending: Array<() => void> = []
    vi.mocked(lookupWord).mockImplementation(w => w === 'many'
      ? lookup('x').then(() => word('many', range('m', 2)))
      : new Promise(r => pending.push(() => r(word(w, [])))))
    await search(el, 'many')
    await flush()
    expect(pending).toHaveLength(2)
    const fg = el.shadowRoot!.querySelector('mf-force-graph') as unknown as { loading: boolean }
    expect(fg.loading).toBe(true)
    pending.splice(0).forEach(go => go())
    await flush()
    expect(fg.loading).toBe(false)
  })

  // Rule: glimpses that finish within about 300 ms of each other reach the graph in one
  // update, and the last of a wave is never held back.
  it('sends glimpses that finish close together to the graph in one update', async () => {
    const release: Record<string, () => void> = {}
    vi.mocked(lookupWord).mockImplementation(w => w === 'sun'
      ? Promise.resolve(word('sun', ['ray', 'glow', 'beam']))
      : new Promise(r => { release[w] = () => r(word(w, [`${w}1`])) }))
    await search(el, 'sun')
    await flush()
    expect(Object.keys(release).sort()).toEqual(['beam', 'glow', 'ray'])
    const feeds = vi.fn()
    const proto = Object.getPrototypeOf(graph())
    const desc = Object.getOwnPropertyDescriptor(proto, 'graphData')!
    Object.defineProperty(graph(), 'graphData', {
      configurable: true,
      get() { return desc.get!.call(this) },
      // Only a new value is an update; Lit may re-set the same object, which changes nothing.
      set(v) { if (v !== desc.get!.call(this)) feeds(); desc.set!.call(this, v) },
    })
    release.ray()
    await flush()
    release.glow()
    await flush()
    expect(feeds).not.toHaveBeenCalled() // beam is still in flight, so the window is open
    await new Promise(r => setTimeout(r, 320))
    await flush()
    expect(feeds).toHaveBeenCalledTimes(1)
    expect(node('ray1')).toBeDefined()
    expect(node('glow1')).toBeDefined()
    release.beam()
    await flush()
    expect(feeds).toHaveBeenCalledTimes(2) // the last of the wave goes at once
    expect(node('beam1')).toBeDefined()
    delete (graph() as Record<string, unknown>).graphData
  })

  it('clicking a glimpsed word reuses its lookup, solidifies its ghosts and glimpses each of its words', async () => {
    vi.mocked(lookupWord).mockClear()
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

  it('drops a glimpse that lands after a new search', async () => {
    let release!: () => void
    vi.mocked(lookupWord).mockImplementation(w => w === 'blaze'
      ? new Promise(r => { release = () => r(dict.blaze) })
      : lookup(w))
    await search(el, 'fire')
    await flush()
    vi.mocked(lookupWord).mockImplementation(w => w === 'water' ? Promise.resolve(word('water', ['aqua'])) : lookup(w))
    await search(el, 'water')
    await flush()
    release()
    await flush()
    expect(node('b1')).toBeUndefined()
    expect(node('aqua')).toBeDefined()
  })

  it('logs a failed glimpse and does not retry it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(lookupWord).mockImplementation(w => w === 'flame' ? Promise.reject(new Error('down')) : lookup(w))
    await search(el, 'fire')
    await flush()
    expect(warn.mock.calls.some(c => String(c[0]).includes('glimpse failed'))).toBe(true)
    const flameCalls = lookedUp().filter(w => w === 'flame').length
    await click('blaze')
    expect(lookedUp().filter(w => w === 'flame').length).toBe(flameCalls)
  })
})

describe('mf-app grading mode', () => {
  let el: MfApp

  beforeEach(async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200 } as Response)
    localStorage.clear()
    window.location.hash = ''
    el = new MfApp()
    document.body.appendChild(el)
    await el.updateComplete
    // let probe resolve
    await new Promise(r => setTimeout(r, 50))
    await el.updateComplete
  })

  afterEach(() => {
    document.body.removeChild(el)
    vi.restoreAllMocks()
    window.location.hash = ''
    localStorage.clear()
  })

  it('shows toggle when probe returns 200', async () => {
    expect(el.shadowRoot!.querySelector('[data-testid="grade-toggle"]')).toBeTruthy()
  })

  it('hides toggle when probe returns 404', async () => {
    document.body.removeChild(el)
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 404 } as Response)
    el = new MfApp()
    document.body.appendChild(el)
    await el.updateComplete
    await new Promise(r => setTimeout(r, 50))
    await el.updateComplete
    expect(el.shadowRoot!.querySelector('[data-testid="grade-toggle"]')).toBeFalsy()
  })

  it('forces mode to browse on handleAuthExpired', async () => {
    ;(el as any).mode = 'grade'
    await el.updateComplete
    ;(el as any).handleAuthExpired()
    await el.updateComplete
    expect((el as any).mode).toBe('browse')
    expect((el as any).errorMessage).toContain('Auth expired')
  })

  it('persists mode to localStorage on toggle click', async () => {
    const btn = el.shadowRoot!.querySelector('[data-testid="grade-toggle"]') as HTMLButtonElement
    expect(btn).toBeTruthy()
    btn.click()
    await el.updateComplete
    expect(localStorage.getItem('mf-mode')).toBeTruthy()
  })
})

describe('mf-app grade-mode integration', () => {
  let el: MfApp

  // Minimal stub for a grading fetch that returns the right shapes per endpoint
  function makeFetchStub() {
    return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = input.toString()
      if (url.includes('/healthz')) {
        return { ok: true, status: 200, json: async () => ({}) } as Response
      }
      if (url.includes('/topics')) {
        return {
          ok: true, status: 200,
          json: async () => ({ topics: [{ topic: 'fire', topic_synset_id: 's1' }] }),
        } as Response
      }
      if (url.includes('/chains')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            count: 1,
            records: [{
              schema_version: 'chain.v1',
              topic: 'fire', topic_synset_id: 's1',
              vehicle: 'blaze', vehicle_synset_id: 'v1',
              proposer: 'test', round: 1,
              chain: [{ phrase: 'fire', head: 'fire', synset_id: 's1' }, { phrase: 'blaze', head: 'blaze', synset_id: 'v1' }],
              chain_signature: 'sig1',
              generated_at: '2026-01-01T00:00:00Z',
            }],
          }),
        } as Response
      }
      if (url.includes('/judgements') && (input as Request).method === 'POST') {
        return {
          ok: true, status: 200,
          json: async () => ({ schema_version: 'judgement.v1', ts: '2026-01-01T00:00:00Z' }),
        } as Response
      }
      if (url.includes('/judgements')) {
        return {
          ok: true, status: 200,
          json: async () => ({ count: 0, records: [] }),
        } as Response
      }
      if (url.includes('/design-notes') && (input as Request).method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ ts: '2026-01-01T00:00:00Z' }) } as Response
      }
      if (url.includes('/design-notes')) {
        return { ok: true, status: 200, json: async () => ({ content: 'existing note' }) } as Response
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response
    })
  }

  beforeEach(async () => {
    makeFetchStub()
    localStorage.clear()
    window.location.hash = ''
    el = new MfApp()
    document.body.appendChild(el)
    await el.updateComplete
    // let probe resolve
    await new Promise(r => setTimeout(r, 50))
    await el.updateComplete
  })

  afterEach(() => {
    document.body.removeChild(el)
    vi.restoreAllMocks()
    window.location.hash = ''
    localStorage.clear()
  })

  it('renders mobile flat-text layout when viewportWidth < 900', async () => {
    ;(el as any).mode = 'grade'
    ;(el as any).viewportWidth = 600
    await el.updateComplete
    const mobileLayout = el.shadowRoot!.querySelector('[data-testid="grade-layout-mobile"]')
    expect(mobileLayout).not.toBeNull()
    const desktopLayout = el.shadowRoot!.querySelector('[data-testid="grade-layout"]')
    expect(desktopLayout).toBeNull()
  })

  it('renders desktop layout when viewportWidth >= 900', async () => {
    ;(el as any).mode = 'grade'
    ;(el as any).viewportWidth = 1200
    await el.updateComplete
    const desktopLayout = el.shadowRoot!.querySelector('[data-testid="grade-layout"]')
    expect(desktopLayout).not.toBeNull()
    const mobileLayout = el.shadowRoot!.querySelector('[data-testid="grade-layout-mobile"]')
    expect(mobileLayout).toBeNull()
  })

  it('mobile chain-card label shows prose phrases, not snapped heads (phrase-as-node)', async () => {
    ;(el as any).mode = 'grade'
    ;(el as any).viewportWidth = 600
    ;(el as any).pathFilter = 'both'
    ;(el as any).gradeChains = [{
      schema_version: 'chain.v1',
      topic: 'anchor', vehicle: 'habit',
      topic_synset_id: '', vehicle_synset_id: '',
      chain_signature: 'c'.repeat(64),
      chain: [
        { phrase: 'anchor', head: 'anchor', synset_id: '' },
        { phrase: 'resists change', head: 'resistance', synset_id: '' },
        { phrase: 'habit', head: 'habit', synset_id: '' },
      ],
      proposer: 'sonnet_v1', round: 1, generated_at: 'x',
    }]
    await el.updateComplete
    const card = el.shadowRoot!.querySelector('[data-testid="chain-card"]')!
    const text = card.textContent || ''
    expect(text).toContain('resists change')  // phrase is now the primary label
    expect(text).not.toContain('resistance')  // snapped head not shown in card label
  })

  it('topic-selected event fetches chains and judgements then populates gradeChains', async () => {
    ;(el as any).mode = 'grade'
    ;(el as any).viewportWidth = 600
    await el.updateComplete

    const picker = el.shadowRoot!.querySelector('mf-topic-picker')
    picker!.dispatchEvent(new CustomEvent('topic-selected', {
      detail: { topic: 'fire', topic_synset_id: 's1' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 50))
    await el.updateComplete

    const cards = el.shadowRoot!.querySelectorAll('[data-testid="chain-card"]')
    expect(cards.length).toBeGreaterThan(0)
    expect(cards[0].textContent).toContain('fire')
  })

  it('verdict-submit POSTs to judgements and clears selectedChain', async () => {
    ;(el as any).mode = 'grade'
    ;(el as any).viewportWidth = 600
    // Simulate a chain being loaded and selected
    ;(el as any).gradeChains = [{
      schema_version: 'chain.v1',
      topic: 'fire', topic_synset_id: 's1',
      vehicle: 'blaze', vehicle_synset_id: 'v1',
      proposer: 'test', round: 1,
      chain: [{ phrase: 'fire', head: 'fire', synset_id: 's1' }, { phrase: 'blaze', head: 'blaze', synset_id: 'v1' }],
      chain_signature: 'sig1',
      generated_at: '2026-01-01T00:00:00Z',
    }]
    ;(el as any).selectedChain = (el as any).gradeChains[0]
    await el.updateComplete

    const postSpy = vi.spyOn((el as any).gradingClient, 'postJudgement')

    const gradePanel = el.shadowRoot!.querySelector('mf-grade-panel')
    expect(gradePanel).not.toBeNull()
    gradePanel!.dispatchEvent(new CustomEvent('verdict-submit', {
      detail: { linkage: 'good', metaphor: 'live', tiers: ['strong', 'surprising'], confidence: 'high', notes: '' },
      bubbles: true,
      composed: true,
    }))

    await new Promise(r => setTimeout(r, 50))
    await el.updateComplete

    // The posted judgement is a v2 record built from the two-axis detail
    expect(postSpy).toHaveBeenCalledTimes(1)
    const posted = postSpy.mock.calls[0][0] as any
    expect(posted).toMatchObject({
      schema_version: 'judgement.v2',
      judged_by: 'julian',
      chain_signature: 'sig1',
      linkage: 'good',
      metaphor: 'live',
      confidence: 'high',
    })
    // tiers from the detail ride onto the posted v2 record verbatim
    expect(posted.tiers).toEqual(['strong', 'surprising'])
    expect(posted).not.toHaveProperty('label')
    expect(posted).not.toHaveProperty('tier')

    // After submit, selectedChain should be cleared
    expect((el as any).selectedChain).toBeNull()
  })

  it('desktop grade layout passes .mode, .gradeChains, .judgements, .viewportWidth to force-graph', async () => {
    ;(el as any).mode = 'grade'
    ;(el as any).viewportWidth = 1200
    ;(el as any).gradeChains = [{
      schema_version: 'chain.v1',
      topic: 'fire', topic_synset_id: 's1',
      vehicle: 'blaze', vehicle_synset_id: 'v1',
      proposer: 'test', round: 1,
      chain: [{ phrase: 'fire', head: 'fire', synset_id: 's1' }, { phrase: 'blaze', head: 'blaze', synset_id: 'v1' }],
      chain_signature: 'sig1',
      generated_at: '2026-01-01T00:00:00Z',
    }]
    ;(el as any).gradeJudgements = [{
      schema_version: 'judgement.v1', judged_by: 'julian', round: 1,
      topic: 'fire', topic_synset_id: 's1',
      vehicle: 'blaze', vehicle_synset_id: 'v1',
      proposer: 'test', chain_signature: 'sig1',
      label: 'live', confidence: 'high', notes: '', supersedes_ts: null,
    }]
    await el.updateComplete

    const desktopLayout = el.shadowRoot!.querySelector('[data-testid="grade-layout"]')
    expect(desktopLayout).not.toBeNull()

    const fg = el.shadowRoot!.querySelector('.grade-graph-pane mf-force-graph') as any
    expect(fg).not.toBeNull()
    expect(fg.mode).toBe('grade')
    expect(fg.gradeChains).toHaveLength(1)
    expect(fg.judgements).toHaveLength(1)
    expect(fg.viewportWidth).toBe(1200)
  })

  describe('tri-state path filter (C2 v2)', () => {
    it('renders an always-visible 3-way path filter in desktop grade view, defaulting to Both', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      await el.updateComplete

      const control = el.shadowRoot!.querySelector('[data-testid="path-filter"]')
      expect(control).not.toBeNull()
      const both = el.shadowRoot!.querySelector('[data-testid="path-filter-both"]') as HTMLButtonElement
      const ungraded = el.shadowRoot!.querySelector('[data-testid="path-filter-ungraded"]') as HTMLButtonElement
      const graded = el.shadowRoot!.querySelector('[data-testid="path-filter-graded"]') as HTMLButtonElement
      expect(both).not.toBeNull()
      expect(ungraded).not.toBeNull()
      expect(graded).not.toBeNull()
      expect((el as any).pathFilter).toBe('both')
      expect(both.getAttribute('aria-pressed')).toBe('true')
    })

    it('passes pathFilter="both" to force-graph by default', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      await el.updateComplete

      const fg = el.shadowRoot!.querySelector('.grade-graph-pane mf-force-graph') as any
      expect(fg.pathFilter).toBe('both')
    })

    it('clicking Ungraded sets pathFilter and threads it to force-graph', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      await el.updateComplete

      const ungraded = el.shadowRoot!.querySelector('[data-testid="path-filter-ungraded"]') as HTMLButtonElement
      ungraded.click()
      await el.updateComplete

      expect((el as any).pathFilter).toBe('ungraded')
      const fg = el.shadowRoot!.querySelector('.grade-graph-pane mf-force-graph') as any
      expect(fg.pathFilter).toBe('ungraded')
    })

    it('clicking Graded sets pathFilter="graded"', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      await el.updateComplete

      const graded = el.shadowRoot!.querySelector('[data-testid="path-filter-graded"]') as HTMLButtonElement
      graded.click()
      await el.updateComplete

      expect((el as any).pathFilter).toBe('graded')
      const graded2 = el.shadowRoot!.querySelector('[data-testid="path-filter-graded"]') as HTMLButtonElement
      expect(graded2.getAttribute('aria-pressed')).toBe('true')
    })

    it('renders the 3-way path filter in mobile grade view too', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 600
      await el.updateComplete

      const control = el.shadowRoot!.querySelector('[data-testid="path-filter"]')
      expect(control).not.toBeNull()
    })
  })

  describe('collapsible notes overlay (C1)', () => {
    it('hides mf-design-notes by default but shows the toggle on desktop grade view', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      await el.updateComplete

      // The collapse toggle is always visible
      const toggle = el.shadowRoot!.querySelector('[data-testid="notes-overlay-toggle"]')
      expect(toggle).not.toBeNull()

      // Collapsed by default — mf-design-notes is not rendered
      expect(el.shadowRoot!.querySelector('mf-design-notes')).toBeNull()
    })

    it('reveals mf-design-notes (with history threaded through) when the toggle is clicked', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      ;(el as any).notesHistory = 'existing note'
      await el.updateComplete

      const toggle = el.shadowRoot!.querySelector('[data-testid="notes-overlay-toggle"]') as HTMLButtonElement
      toggle.click()
      await el.updateComplete

      const notes = el.shadowRoot!.querySelector('mf-design-notes')
      expect(notes).not.toBeNull()
      expect((notes as any).history).toBe('existing note')
    })

    it('collapses again when the toggle is clicked a second time', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      await el.updateComplete

      const toggle = el.shadowRoot!.querySelector('[data-testid="notes-overlay-toggle"]') as HTMLButtonElement
      toggle.click()
      await el.updateComplete
      expect(el.shadowRoot!.querySelector('mf-design-notes')).not.toBeNull()

      toggle.click()
      await el.updateComplete
      expect(el.shadowRoot!.querySelector('mf-design-notes')).toBeNull()
    })

    it('no longer renders the bottom notes-row in the desktop flow', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      await el.updateComplete

      expect(el.shadowRoot!.querySelector('.grade-notes-row')).toBeNull()
    })
  })

  describe('pending-judgements queue (I2)', () => {
    const CHAIN = {
      schema_version: 'chain.v1' as const,
      topic: 'fire', topic_synset_id: 's1',
      vehicle: 'blaze', vehicle_synset_id: 'v1',
      proposer: 'test', round: 1,
      chain: [{ phrase: 'fire', head: 'fire', synset_id: 's1' }, { phrase: 'blaze', head: 'blaze', synset_id: 'v1' }],
      chain_signature: 'sig1',
      generated_at: '2026-01-01T00:00:00Z',
    }

    it('failed POST after retries pushes judgement to localStorage and sets banner', async () => {
      // Simulate exhausted retries — all POST calls fail with 500
      vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
        const url = input.toString()
        if (url.includes('/healthz')) {
          return { ok: true, status: 200, json: async () => ({}) } as Response
        }
        if (url.includes('/judgements')) {
          return { ok: false, status: 500, json: async () => ({}) } as Response
        }
        return { ok: true, status: 200, json: async () => ({}) } as Response
      })

      ;(el as any).mode = 'grade'
      ;(el as any).selectedChain = CHAIN
      await el.updateComplete

      // Directly call the handler to bypass retry delays
      // We monkeypatch the client's postJudgement to throw immediately
      const clientSpy = vi.spyOn((el as any).gradingClient, 'postJudgement').mockRejectedValue(
        new Error('postJudgement: 500')
      )

      await (el as any).handleVerdictSubmit(
        new CustomEvent('verdict-submit', {
          detail: { linkage: 'good', metaphor: 'live', tiers: [], confidence: 'high', notes: '' },
          bubbles: true,
          composed: true,
        })
      )
      await el.updateComplete

      // Queue should have 1 entry
      expect((el as any).pendingQueue).toHaveLength(1)
      // localStorage should be written with a v2 record (two axes, no flat label)
      const stored = JSON.parse(localStorage.getItem('pending_judgements') ?? '[]')
      expect(stored).toHaveLength(1)
      expect(stored[0].chain_signature).toBe('sig1')
      expect(stored[0].schema_version).toBe('judgement.v2')
      expect(stored[0].linkage).toBe('good')
      expect(stored[0].metaphor).toBe('live')
      expect(stored[0]).not.toHaveProperty('label')
      // Banner should mention pending
      expect((el as any).errorMessage).toContain('pending')
      // selectedChain cleared so grading can continue
      expect((el as any).selectedChain).toBeNull()

      clientSpy.mockRestore()
    })

    it('successful POST flushes the pending queue', async () => {
      // Pre-populate the queue with one pending entry
      const pendingJudgement = {
        schema_version: 'judgement.v2' as const,
        judged_by: 'julian', round: 1,
        topic: 'fire', topic_synset_id: 's1',
        vehicle: 'smoke', vehicle_synset_id: 'v2',
        proposer: 'test', chain_signature: 'sig_pending',
        linkage: 'good' as const, metaphor: 'dead' as const, tiers: [],
        confidence: 'high' as const, notes: '', supersedes_ts: null,
      }
      ;(el as any).pendingQueue = [pendingJudgement]
      ;(el as any).savePendingQueue()

      ;(el as any).mode = 'grade'
      ;(el as any).selectedChain = CHAIN
      await el.updateComplete

      // POST succeeds for both the current judgement and the pending one
      const clientSpy = vi.spyOn((el as any).gradingClient, 'postJudgement').mockResolvedValue({
        schema_version: 'judgement.v2', ts: '2026-01-01T00:00:00Z',
      } as any)
      const getJudgementsSpy = vi.spyOn((el as any).gradingClient, 'getJudgements').mockResolvedValue({ count: 0, records: [] })

      await (el as any).handleVerdictSubmit(
        new CustomEvent('verdict-submit', {
          detail: { linkage: 'good', metaphor: 'live', tiers: [], confidence: 'high', notes: '' },
          bubbles: true,
          composed: true,
        })
      )
      await el.updateComplete

      // Queue should now be empty
      expect((el as any).pendingQueue).toHaveLength(0)
      const stored = JSON.parse(localStorage.getItem('pending_judgements') ?? '[]')
      expect(stored).toHaveLength(0)

      clientSpy.mockRestore()
      getJudgementsSpy.mockRestore()
    })

    it('threads step_apt_senses from the submit detail into the POSTed record', async () => {
      // The panel serialises operator ticks into the detail; dropping them at
      // record assembly silently destroys careful per-hop grading work.
      ;(el as any).mode = 'grade'
      ;(el as any).selectedChain = CHAIN
      await el.updateComplete
      const clientSpy = vi.spyOn((el as any).gradingClient, 'postJudgement').mockResolvedValue({
        schema_version: 'judgement.v2', ts: '2026-01-01T00:00:00Z',
      } as any)
      const getJudgementsSpy = vi.spyOn((el as any).gradingClient, 'getJudgements').mockResolvedValue({ count: 0, records: [] })

      await (el as any).handleVerdictSubmit(
        new CustomEvent('verdict-submit', {
          detail: {
            linkage: 'good', metaphor: 'live', tiers: [], tags: [],
            confidence: 'high', notes: '',
            step_apt_senses: [{ step_idx: 1, synset_id: '70002' }, { step_idx: 2, synset_id: '80001' }],
          },
          bubbles: true, composed: true,
        })
      )
      const posted = clientSpy.mock.calls[0][0]
      expect(posted.step_apt_senses).toEqual([
        { step_idx: 1, synset_id: '70002' }, { step_idx: 2, synset_id: '80001' },
      ])
      clientSpy.mockRestore()
      getJudgementsSpy.mockRestore()
    })

    it('initGradeMode loads pending queue from localStorage', async () => {
      const existing = [{ schema_version: 'judgement.v1', chain_signature: 'queued1' }]
      localStorage.setItem('pending_judgements', JSON.stringify(existing))

      // Trigger initGradeMode by calling it directly
      ;(el as any).pendingQueue = []
      await (el as any).initGradeMode()

      expect((el as any).pendingQueue).toHaveLength(1)
      expect((el as any).pendingQueue[0].chain_signature).toBe('queued1')
    })
  })

  it('401 from postJudgement forces browse mode and sets errorMessage', async () => {
    // Override the fetch mock so any call to /judgements returns 401
    // (GradingClient.postJudgement calls fetch(url, {method:'POST'}) — the 4xx branch
    // throws immediately without retry, which propagates to handleVerdictSubmit)
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = input.toString()
      if (url.includes('/judgements')) {
        return { ok: false, status: 401, json: async () => ({}) } as Response
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response
    })

    ;(el as any).mode = 'grade'
    ;(el as any).selectedChain = {
      schema_version: 'chain.v1',
      topic: 'fire', topic_synset_id: 's1',
      vehicle: 'blaze', vehicle_synset_id: 'v1',
      proposer: 'test', round: 1,
      chain: [{ phrase: 'fire', head: 'fire', synset_id: 's1' }],
      chain_signature: 'sig1',
      generated_at: '2026-01-01T00:00:00Z',
    }
    await el.updateComplete

    // Directly call the handler — this avoids depending on DOM event routing
    await (el as any).handleVerdictSubmit(
      new CustomEvent('verdict-submit', {
        detail: { linkage: 'good', metaphor: 'live', tiers: [], confidence: 'high', notes: '' },
        bubbles: true,
        composed: true,
      })
    )
    await el.updateComplete

    expect((el as any).mode).toBe('browse')
    expect((el as any).errorMessage).toContain('Auth expired')
  })

  describe('prior notes in re-grade banner (C3)', () => {
    const chain = {
      schema_version: 'chain.v1' as const,
      topic: 'fire', topic_synset_id: 's1',
      vehicle: 'blaze', vehicle_synset_id: 'v1',
      proposer: 'test', round: 1,
      chain: [{ phrase: 'fire', head: 'fire', synset_id: 's1' }, { phrase: 'blaze', head: 'blaze', synset_id: 'v1' }],
      chain_signature: 'sig1',
      generated_at: '2026-01-01T00:00:00Z',
    }

    // v2 judgement factory — the two axes + multi-select tiers replace the flat label.
    const judgement = (overrides: Record<string, unknown>) => ({
      schema_version: 'judgement.v2', judged_by: 'julian', round: 1,
      topic: 'fire', topic_synset_id: 's1',
      vehicle: 'blaze', vehicle_synset_id: 'v1',
      proposer: 'test', chain_signature: 'sig1',
      linkage: 'good', metaphor: 'dead', tiers: [],
      confidence: 'high', notes: '', supersedes_ts: null,
      ...overrides,
    })

    it('guided walk is BLIND: priorVerdict stays null even when a judgement exists', async () => {
      // The guided-walk anchoring guard withholds judge_verdict + cohort server-side,
      // but the client was re-anchoring from its own judgements store — showing the
      // operator their prior verdict/notes mid re-grade. Guided must render cold.
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      ;(el as any).gradeView = 'guided'
      ;(el as any).guidedEntries = [{
        chain_signature: 'sig1', topic: 'fire', vehicle: 'blaze', order: 0, record: chain,
      }]
      ;(el as any).guidedPos = 0
      ;(el as any).guidedJudgements = [
        judgement({ linkage: 'bad', metaphor: 'live', notes: 'prior pass — must not leak', ts: '2026-06-01T00:00:00Z' }),
      ]
      await el.updateComplete
      const walk = el.shadowRoot!.querySelector('[data-testid=grade-guided]') as any
      expect(walk).not.toBeNull()
      expect(walk.priorVerdict).toBeNull()

      // Opt-in prefill (amendment passes): toggling ON threads the prior verdict.
      ;(el as any).guidedPrefill = true
      await el.updateComplete
      expect(walk.priorVerdict).toMatchObject({ linkage: 'bad', metaphor: 'live' })
      ;(el as any).guidedPrefill = false
      await el.updateComplete
      expect(walk.priorVerdict).toBeNull()
    })

    it('fetches sense inventories for the current chain steps and threads them to the guided walk', async () => {
      const getSenses = vi.fn(async (key: string) => ({
        key, senses: key === 'fire' ? [{ synset_id: 's1', sensenum: 1, tagcount: 4, definition: 'combustion', pos: 'n' }] : [],
      }))
      ;(el as any).gradingClient.getSenses = getSenses
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      ;(el as any).gradeView = 'guided'
      ;(el as any).guidedEntries = [{
        chain_signature: 'sig1', topic: 'fire', vehicle: 'blaze', order: 0, record: chain,
      }]
      ;(el as any).guidedPos = 0
      await el.updateComplete
      await new Promise((r) => setTimeout(r, 0)) // let the async inventory fetch settle
      await el.updateComplete
      // one fetch per unique canonical step phrase (fire, blaze)
      const keys = getSenses.mock.calls.map((c) => c[0]).sort()
      expect(keys).toEqual(['blaze', 'fire'])
      const walk = el.shadowRoot!.querySelector('[data-testid=grade-guided]') as any
      expect(walk.senseInventories['fire']).toHaveLength(1)
      expect(walk.senseInventories['blaze']).toEqual([])
    })

    it('fetches the HEAD lemma inventory too for multi-word steps (fan fallback)', async () => {
      const getSenses = vi.fn(async (key: string) => ({ key, senses: [] }))
      ;(el as any).gradingClient.getSenses = getSenses
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      ;(el as any).gradeView = 'guided'
      const multiword = {
        ...chain,
        chain: [
          { phrase: 'fire', head: 'fire', synset_id: 's1' },
          { phrase: 'buried wound', head: 'wound', synset_id: 's9' },
        ],
      }
      ;(el as any).guidedEntries = [{
        chain_signature: 'sig1', topic: 'fire', vehicle: 'buried wound', order: 0, record: multiword,
      }]
      ;(el as any).guidedPos = 0
      await el.updateComplete
      await new Promise((r) => setTimeout(r, 0))
      const keys = getSenses.mock.calls.map((c) => c[0]).sort()
      expect(keys).toEqual(['buried wound', 'fire', 'wound'])
    })

    it('threads the latest judgement axes, tiers and notes into the priorVerdict prop', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      ;(el as any).gradeChains = [chain]
      ;(el as any).gradeJudgements = [
        judgement({ linkage: 'bad', metaphor: 'live', notes: 'first pass — padding', ts: '2026-05-30T00:00:00Z' }),
        judgement({ linkage: 'good', metaphor: 'live', tiers: ['strong', 'surprising'], notes: 'merge: too literal', ts: '2026-05-31T00:00:00Z' }),
      ]
      ;(el as any).selectedChain = chain
      await el.updateComplete

      const panel = el.shadowRoot!.querySelector('mf-grade-panel') as any
      expect(panel).not.toBeNull()
      expect(panel.priorVerdict).not.toBeNull()
      expect(panel.priorVerdict).toMatchObject({
        linkage: 'good', metaphor: 'live', notes: 'merge: too literal',
      })
      expect(panel.priorVerdict.tiers).toEqual(['strong', 'surprising'])
      expect(panel.priorVerdict.ts).toBe('2026-05-31T00:00:00Z')
      expect(panel.priorVerdict).not.toHaveProperty('label')
    })

    it('maps a stored v1 label into the v2 priorVerdict shape via normaliseJudgement', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      ;(el as any).gradeChains = [chain]
      // A legacy v1 record carrying `label` (no axes) — read-compat path.
      ;(el as any).gradeJudgements = [{
        schema_version: 'judgement.v1', judged_by: 'julian', round: 1,
        topic: 'fire', topic_synset_id: 's1', vehicle: 'blaze', vehicle_synset_id: 'v1',
        proposer: 'test', chain_signature: 'sig1',
        label: 'dead', confidence: 'high', notes: 'old pass', ts: '2026-05-31T00:00:00Z', supersedes_ts: null,
      }]
      ;(el as any).selectedChain = chain
      await el.updateComplete

      const panel = el.shadowRoot!.querySelector('mf-grade-panel') as any
      expect(panel.priorVerdict).toMatchObject({
        linkage: 'good', metaphor: 'dead', notes: 'old pass',
      })
      expect(panel.priorVerdict.tiers).toEqual([])
    })

    it('threads confidence and tags into the priorVerdict prop', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      ;(el as any).gradeChains = [chain]
      ;(el as any).gradeJudgements = [
        judgement({ confidence: 'med', tags: ['leap', 'bad_head'], ts: '2026-05-31T00:00:00Z' }),
      ]
      ;(el as any).selectedChain = chain
      await el.updateComplete
      const panel = el.shadowRoot!.querySelector('mf-grade-panel') as any
      expect(panel.priorVerdict.confidence).toBe('med')
      expect(panel.priorVerdict.tags).toEqual(['leap', 'bad_head'])
    })

    it('a re-grade sets supersedes_ts to the prior verdict ts', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).gradeChains = [chain]
      ;(el as any).gradeJudgements = [judgement({ ts: '2026-05-30T00:00:00Z' })]
      ;(el as any).selectedChain = chain
      await el.updateComplete
      const postSpy = vi.spyOn((el as any).gradingClient, 'postJudgement').mockResolvedValue({} as any)
      vi.spyOn((el as any).gradingClient, 'getJudgements').mockResolvedValue({ count: 0, records: [] })
      await (el as any).handleVerdictSubmit(new CustomEvent('verdict-submit', {
        detail: { linkage: 'good', metaphor: 'dead', tiers: [], tags: [], confidence: 'high', notes: '' },
      }))
      expect(postSpy.mock.calls[0][0].supersedes_ts).toBe('2026-05-30T00:00:00Z')
      postSpy.mockRestore()
    })

    it('a first grade (no prior) sets supersedes_ts null', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).gradeChains = [chain]
      ;(el as any).gradeJudgements = []
      ;(el as any).selectedChain = chain
      await el.updateComplete
      const postSpy = vi.spyOn((el as any).gradingClient, 'postJudgement').mockResolvedValue({} as any)
      vi.spyOn((el as any).gradingClient, 'getJudgements').mockResolvedValue({ count: 0, records: [] })
      await (el as any).handleVerdictSubmit(new CustomEvent('verdict-submit', {
        detail: { linkage: 'good', metaphor: 'live', tiers: [], tags: [], confidence: 'high', notes: '' },
      }))
      expect(postSpy.mock.calls[0][0].supersedes_ts).toBeNull()
      postSpy.mockRestore()
    })

    it('threads empty notes when the latest judgement has none', async () => {
      ;(el as any).mode = 'grade'
      ;(el as any).viewportWidth = 1200
      ;(el as any).gradeChains = [chain]
      ;(el as any).gradeJudgements = [judgement({ linkage: 'good', metaphor: 'live', notes: '', ts: '2026-05-31T00:00:00Z' })]
      ;(el as any).selectedChain = chain
      await el.updateComplete

      const panel = el.shadowRoot!.querySelector('mf-grade-panel') as any
      expect(panel.priorVerdict.notes).toBe('')
    })
  })
})

describe('mf-app walk view', () => {
  let el: MfApp

  function walkEntry(topic: string, sig: string, dwellIndex: number, dwellN: number) {
    return {
      chain_signature: sig, topic, vehicle: 'v', dwell_index: dwellIndex, dwell_n: dwellN,
      record: {
        schema_version: 'chain.v1',
        topic, topic_synset_id: 's1', vehicle: 'v', vehicle_synset_id: 'v1',
        proposer: 't', round: 2,
        chain: [{ phrase: topic, head: topic, synset_id: 's1' }, { phrase: 'v', head: 'v', synset_id: 'v1' }],
        chain_signature: sig, generated_at: '2026-01-01T00:00:00Z',
      },
    }
  }

  function makeWalkFetchStub(
    entries: ReturnType<typeof walkEntry>[],
    opts: { judgements?: any[]; walkFails?: boolean } = {},
  ) {
    const judgements = opts.judgements ?? []
    return vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = input.toString()
      const method = (input as Request).method
      if (url.includes('/healthz')) return { ok: true, status: 200, json: async () => ({}) } as Response
      if (url.includes('/topics')) return { ok: true, status: 200, json: async () => ({ topics: [{ topic: 'anger', topic_synset_id: 's1' }] }) } as Response
      if (url.includes('/walk')) {
        if (opts.walkFails) return { ok: false, status: 500, json: async () => ({}) } as Response
        return { ok: true, status: 200, json: async () => ({ count: entries.length, entries }) } as Response
      }
      if (url.includes('/judgements') && method === 'POST') return { ok: true, status: 200, json: async () => ({ schema_version: 'judgement.v2', ts: '2026-01-01T00:00:00Z' }) } as Response
      if (url.includes('/judgements')) return { ok: true, status: 200, json: async () => ({ count: judgements.length, records: judgements }) } as Response
      if (url.includes('/design-notes')) return { ok: true, status: 200, json: async () => ({ content: '' }) } as Response
      return { ok: false, status: 404, json: async () => ({}) } as Response
    })
  }

  async function mountGradeDesktop(
    entries: ReturnType<typeof walkEntry>[],
    opts: { judgements?: any[]; walkFails?: boolean } = {},
  ): Promise<MfApp> {
    makeWalkFetchStub(entries, opts)
    localStorage.clear()
    window.location.hash = ''
    const app = new MfApp()
    document.body.appendChild(app)
    await app.updateComplete
    await new Promise(r => setTimeout(r, 50))
    ;(app as any).mode = 'grade'
    ;(app as any).viewportWidth = 1200
    await app.updateComplete
    return app
  }

  async function enterWalk(app: MfApp): Promise<void> {
    const btn = app.shadowRoot!.querySelector('[data-testid="grade-view-walk"]') as HTMLButtonElement
    btn.click()
    await new Promise(r => setTimeout(r, 0))
    await app.updateComplete
  }

  afterEach(() => {
    if (el && el.parentNode) document.body.removeChild(el)
    vi.restoreAllMocks()
    window.location.hash = ''
    localStorage.clear()
  })

  it('a grade-view toggle is offered in topic view', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 1)])
    expect(el.shadowRoot!.querySelector('[data-testid="grade-view-walk"]')).not.toBeNull()
    expect(el.shadowRoot!.querySelector('[data-testid="grade-view-topic"]')).not.toBeNull()
  })

  it('entering walk fetches the walk and renders the shell on the first chain', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 2), walkEntry('anger', 's2', 1, 2)])
    await enterWalk(el)
    expect(el.shadowRoot!.querySelector('[data-testid="grade-walk-layout"]')).not.toBeNull()
    const walk = el.shadowRoot!.querySelector('mf-grade-walk') as any
    expect(walk.chain.chain_signature).toBe('s1')
    expect(walk.total).toBe(2)
  })

  it('persists the grade view to localStorage', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 1)])
    await enterWalk(el)
    expect(localStorage.getItem('mf-grade-view')).toBe('walk')
  })

  it('shows the force-graph context on desktop but not on mobile', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 1)])
    await enterWalk(el)
    expect(el.shadowRoot!.querySelector('[data-testid="grade-walk-layout"] mf-force-graph')).not.toBeNull()
    ;(el as any).viewportWidth = 500
    await el.updateComplete
    expect(el.shadowRoot!.querySelector('mf-force-graph')).toBeNull()
    expect(el.shadowRoot!.querySelector('mf-grade-walk')).not.toBeNull()
  })

  it('mobile walk uses a scroll container, not the clipped desktop grade-main', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 1)])
    await enterWalk(el)
    ;(el as any).viewportWidth = 500
    await el.updateComplete
    const layout = el.shadowRoot!.querySelector('[data-testid="grade-walk-layout"]')!
    // .grade-main is the desktop graph row (flex:1; overflow:hidden) — must NOT wrap the
    // mobile shell, or the panel clips with no scroll. Mobile uses a scrollable region.
    expect(layout.querySelector('.grade-main')).toBeNull()
    expect(layout.querySelector('.grade-walk-scroll')).not.toBeNull()
    expect(layout.querySelector('.grade-walk-scroll mf-grade-walk')).not.toBeNull()
  })

  it('walk-next advances to the next chain', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 2), walkEntry('anger', 's2', 1, 2)])
    await enterWalk(el)
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-next', { bubbles: true, composed: true }))
    await el.updateComplete
    const walk = el.shadowRoot!.querySelector('mf-grade-walk') as any
    expect(walk.chain.chain_signature).toBe('s2')
    expect((el as any).selectedChain.chain_signature).toBe('s2')
  })

  it('submitting a verdict advances past the graded chain (which stays reviewable)', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 2), walkEntry('anger', 's2', 1, 2)])
    await enterWalk(el)
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('verdict-submit', {
      detail: { linkage: 'good', metaphor: 'live', tiers: [], tags: [], confidence: 'high', notes: '' },
      bubbles: true, composed: true,
    }))
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
    const walk = el.shadowRoot!.querySelector('mf-grade-walk') as any
    expect(walk.chain.chain_signature).toBe('s2')         // advanced to the next ungraded
    expect(walk.total).toBe(2)                            // s1 stays addressable (Prev can review it)
    expect([...(el as any).walkGradedSigs]).toContain('s1')
  })

  it('Prev returns to the chain just graded (for review)', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 2), walkEntry('anger', 's2', 1, 2)])
    await enterWalk(el)
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('verdict-submit', {
      detail: { linkage: 'good', metaphor: 'live', tiers: [], tags: [], confidence: 'high', notes: '' },
      bubbles: true, composed: true,
    }))
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).chain.chain_signature).toBe('s2')
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-prev', { bubbles: true, composed: true }))
    await el.updateComplete
    const walk = el.shadowRoot!.querySelector('mf-grade-walk') as any
    expect(walk.chain.chain_signature).toBe('s1')         // back to the chain we just graded
    expect(walk.graded).toBe(true)
  })

  it('shows an empty state when the walk has no ungraded chains', async () => {
    el = await mountGradeDesktop([])
    await enterWalk(el)
    expect(el.shadowRoot!.querySelector('[data-testid="walk-empty"]')).not.toBeNull()
  })

  it('walk-prev steps back to the previous chain', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 2), walkEntry('anger', 's2', 1, 2)])
    await enterWalk(el)
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-next', { bubbles: true, composed: true }))
    await el.updateComplete
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).chain.chain_signature).toBe('s2')
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-prev', { bubbles: true, composed: true }))
    await el.updateComplete
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).chain.chain_signature).toBe('s1')
    expect((el as any).walkPos).toBe(0)
  })

  it('surfaces an error and no shell when the walk fails to load', async () => {
    el = await mountGradeDesktop([], { walkFails: true })
    await enterWalk(el)
    expect((el as any).errorMessage).toBe('Failed to load walk')
    expect(el.shadowRoot!.querySelector('mf-grade-walk')).toBeNull()
  })

  it('Next skips graded chains by default; skip-off steps through them', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 3), walkEntry('anger', 's2', 1, 3), walkEntry('anger', 's3', 2, 3)])
    await enterWalk(el)
    // grade s1 -> auto-advance over it to s2
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('verdict-submit', {
      detail: { linkage: 'good', metaphor: 'live', tiers: [], tags: [], confidence: 'high', notes: '' },
      bubbles: true, composed: true,
    }))
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).chain.chain_signature).toBe('s2')
    // Prev back to the graded s1, then Next (skip ON) jumps over s1 to s2
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-prev', { bubbles: true, composed: true }))
    await el.updateComplete
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).chain.chain_signature).toBe('s1')
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-next', { bubbles: true, composed: true }))
    await el.updateComplete
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).chain.chain_signature).toBe('s2')
    // skip OFF: from s1, Next steps to the literal next (s1 -> s2 still, but now graded ones are not skipped)
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-prev', { bubbles: true, composed: true }))
    await el.updateComplete // back to s1
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-skip-toggle', { bubbles: true, composed: true }))
    await el.updateComplete
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('walk-next', { bubbles: true, composed: true }))
    await el.updateComplete
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).chain.chain_signature).toBe('s2')
  })

  it('decrements the ungraded-remaining count as chains are graded', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 2), walkEntry('anger', 's2', 1, 2)])
    await enterWalk(el)
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).ungradedLeft).toBe(2)
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('verdict-submit', {
      detail: { linkage: 'good', metaphor: 'live', tiers: [], tags: [], confidence: 'high', notes: '' },
      bubbles: true, composed: true,
    }))
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
    expect((el.shadowRoot!.querySelector('mf-grade-walk') as any).ungradedLeft).toBe(1)
  })

  it('disables Next when no ungraded chains remain ahead', async () => {
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 1)])
    await enterWalk(el)
    el.shadowRoot!.querySelector('mf-grade-walk')!.dispatchEvent(new CustomEvent('verdict-submit', {
      detail: { linkage: 'good', metaphor: 'live', tiers: [], tags: [], confidence: 'high', notes: '' },
      bubbles: true, composed: true,
    }))
    await new Promise(r => setTimeout(r, 0))
    await el.updateComplete
    const walk = el.shadowRoot!.querySelector('mf-grade-walk') as any
    expect(walk.canNext).toBe(false)   // s1 graded, nothing ahead — but it stays reviewable
    expect(walk.graded).toBe(true)
  })

  it('prefills the prior verdict in walk mode from the GLOBAL judgement set', async () => {
    // skip OFF so a session/prior-graded chain stays visible; its prior verdict must echo.
    const prior = {
      schema_version: 'judgement.v2', ts: '2026-05-31T00:00:00Z', judged_by: 'julian', round: 2,
      topic: 'anger', topic_synset_id: 's1', vehicle: 'v', vehicle_synset_id: 'v1', proposer: 't',
      chain_signature: 's1', linkage: 'good', metaphor: 'live', tiers: [], tags: [], confidence: 'high', notes: '',
    }
    el = await mountGradeDesktop([walkEntry('anger', 's1', 0, 1)], { judgements: [prior] })
    await enterWalk(el)
    const panel = el.shadowRoot!.querySelector('mf-grade-walk')!.shadowRoot!.querySelector('mf-grade-panel') as any
    expect(panel.priorVerdict).not.toBeNull()
    expect(panel.priorVerdict.metaphor).toBe('live')
  })

  it('does not render triage priors (liveness/flags) even if an entry carries them', async () => {
    // defensive: the server strips priors, but a stray field must never reach the DOM.
    const leaky = { ...walkEntry('anger', 's1', 0, 1), liveness: 9, bad_head: true, leap: true, weak_linkage: true }
    el = await mountGradeDesktop([leaky as any])
    await enterWalk(el)
    const text = el.shadowRoot!.querySelector('[data-testid="grade-walk-layout"]')!.textContent ?? ''
    expect(text).not.toMatch(/bad_head|weak_linkage|liveness/)
  })
})

describe('mf-app blind re-grade view', () => {
  let el: MfApp

  beforeEach(async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200 } as Response)
    localStorage.clear()
    window.location.hash = ''
    el = new MfApp()
    document.body.appendChild(el)
    await el.updateComplete
    await new Promise(r => setTimeout(r, 50))
    ;(el as any).mode = 'grade'
    ;(el as any).viewportWidth = 1200
    await el.updateComplete
  })

  afterEach(() => {
    document.body.removeChild(el)
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('offers a Blind re-grade view toggle', () => {
    expect(el.shadowRoot!.querySelector('[data-testid="grade-view-regrade"]')).toBeTruthy()
  })

  it('switches to the self-contained re-grade shell, wired with the grading client', async () => {
    ;(el.shadowRoot!.querySelector('[data-testid="grade-view-regrade"]') as HTMLButtonElement).click()
    await el.updateComplete

    expect((el as any).gradeView).toBe('regrade')
    const shell = el.shadowRoot!.querySelector('mf-grade-regrade') as any
    expect(shell).toBeTruthy()
    expect(shell.client).toBe((el as any).gradingClient)
    expect(shell.glosses).toBe((el as any).gradeGlosses)
    // The topic grading layout (graph + panel) is not mounted in this view.
    expect(el.shadowRoot!.querySelector('[data-testid="grade-layout"]')).toBeNull()
    expect(el.shadowRoot!.querySelector('[data-testid="grade-regrade-layout"]')).toBeTruthy()
  })

  it('persists the re-grade view selection across reload', async () => {
    ;(el.shadowRoot!.querySelector('[data-testid="grade-view-regrade"]') as HTMLButtonElement).click()
    await el.updateComplete
    expect(localStorage.getItem('mf-grade-view')).toBe('regrade')
  })

  it('mounts mf-grade-sensecheck with the client when the sense-check view is selected', async () => {
    // el is an mf-app already in grade mode (see the regrade-mount test for setup).
    (el as any).gradeView = 'sensecheck';
    await el.updateComplete;
    const shell = el.shadowRoot!.querySelector('[data-testid="grade-sensecheck"]') as any;
    expect(shell).toBeTruthy();
    expect(shell.client).toBe((el as any).gradingClient);
  });

  // Regression: context-panel clipping on mobile — the scroll container must have
  // overflow-y:auto and a safe-area-aware padding-bottom so the last row clears
  // the mobile browser toolbar. happy-dom doesn't evaluate max()/env(), so we
  // assert the CSS *declaration* text is present in the component's stylesheet.
  it('grade-walk-scroll CSS declares overflow-y:auto and a safe-area-aware padding-bottom', () => {
    // MfApp.styles is a single CSSResult from Lit's css`` tag — access .cssText.
    const raw = (MfApp as any).styles;
    const styleText: string = Array.isArray(raw)
      ? raw.map((s: any) => s.cssText ?? String(s)).join('\n')
      : (raw?.cssText ?? String(raw ?? ''));
    expect(styleText).toMatch(/\.grade-walk-scroll[^}]*overflow-y\s*:\s*auto/s);
    expect(styleText).toMatch(/\.grade-walk-scroll[^}]*padding-bottom\s*:\s*max\s*\(/s);
  });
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
    expect(panel().state.request).toEqual({ kind: 'failed', error: 'busy', retryAfterSeconds: 12 })
    expect(metaphorLinks()).toHaveLength(forest.edges.length)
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

  it('switching to grade mode drops hover and focus, and keeps the forest for the way back', async () => {
    vi.mocked(fetchForest).mockResolvedValue(forest)
    panelEvent({ type: 'forge' })
    await settle()
    panelEvent({ type: 'focus', target: pt('varve') })
    panelEvent({ type: 'hover', target: pt('keloid') })
    await settle()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 404, json: async () => ({}) } as Response)
    ;(el as any).toggleMode()
    await settle()
    expect((el as any).forestState).toMatchObject({ hover: null, focus: null, content: { kind: 'forest' } })
    expect(el.shadowRoot!.querySelector('mf-forest-panel')).toBeNull()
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

  // Rule: every lookup and every glimpse is timed, named by its word.
  it('times each lookup and glimpse', async () => {
    timerStops.length = 0
    await find('fire')
    expect(timerStops).toEqual(expect.arrayContaining([
      { label: 'lookup', details: { word: 'fire', stale: false } },
      { label: 'glimpse', details: { word: 'blaze', stale: false } },
      { label: 'glimpse', details: { word: 'flame', stale: false } },
    ]))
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

  // Rule: a failed glimpse is counted on the failure line.
  it('counts failed glimpses', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(lookupWord).mockImplementation(async w => {
      if (w === 'flame') throw new Error('down')
      return dict[w] ?? word(w, [])
    })
    await find('fire')
    expect(lineOf('nearby-failed')).toMatchObject({ n: 1 })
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

  // Rule: grade mode, which has its own controls in that corner, shows no activity panel.
  it('shows the panel in browse mode only', async () => {
    expect(progress()).not.toBeNull()
    el.mode = 'grade'
    await el.updateComplete
    expect(progress()).toBeNull()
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

  // Rule: grade mode has no overlay.
  it('shows the overlay in browse mode only', async () => {
    await mount()
    expect($('mf-lookup-overlay')).not.toBeNull()
    el.mode = 'grade'
    await el.updateComplete
    expect($('mf-lookup-overlay')).toBeNull()
  })
})

// Rule: the renderer switch, read once at load, picks the browse graph's
// element; the old renderer is the default and the canvas one is loaded only
// when the switch is on.
describe('MfApp renderer switch', () => {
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
    localStorage.removeItem('mf-canvas-graph')
    vi.restoreAllMocks()
  })

  it('draws the graph with the old renderer by default, and never loads the canvas one', async () => {
    const loadsBefore = canvasGraphLoads.count
    await start()
    expect(el.shadowRoot!.querySelector('mf-force-graph')).not.toBeNull()
    expect(el.shadowRoot!.querySelector('mf-canvas-graph')).toBeNull()
    expect(canvasGraphLoads.count).toBe(loadsBefore)
  })

  it('draws the graph with the canvas renderer when the switch is on, and talks to it as to the old one', async () => {
    localStorage.setItem('mf-canvas-graph', '1')
    await start()
    const graph = el.shadowRoot!.querySelector('mf-canvas-graph') as HTMLElement & { focused: string[]; graphData: GraphData }
    expect(graph).not.toBeNull()
    expect(el.shadowRoot!.querySelector('mf-force-graph')).toBeNull()
    expect(canvasGraphLoads.count).toBeGreaterThan(0)
    // The same bindings: the graph data, and the camera aimed at the source.
    expect(graph.graphData.nodes.map(n => n.word)).toContain('blaze')
    expect(graph.focused).toContain(graph.graphData.nodes.find(n => n.relationType === 'central')!.id)
    // The same events: a select makes the word the one Re-Centre offers.
    expect(el.shadowRoot!.querySelector('.recentre')).toBeNull()
    const blaze = graph.graphData.nodes.find(n => n.word === 'blaze')!
    graph.dispatchEvent(new CustomEvent('mf-node-select', { detail: blaze, bubbles: true, composed: true }))
    await settle(el)
    expect(el.shadowRoot!.querySelector('.recentre')?.textContent).toContain('recentre-button')
  })

  it('shows the error banner, naming the way out, when the canvas graph cannot load', async () => {
    localStorage.setItem('mf-canvas-graph', '1')
    await start()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    el.shadowRoot!.querySelector('mf-canvas-graph')!.dispatchEvent(new CustomEvent('mf-graph-error', {
      detail: { error: new Error('wasm missing') }, bubbles: true, composed: true,
    }))
    await el.updateComplete
    expect(el.shadowRoot!.querySelector('mf-error-banner')?.message).toBe('graph-load-failed')
    expect(error).toHaveBeenCalled()
  })
})
