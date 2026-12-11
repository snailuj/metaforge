import { it, expect, vi, afterEach } from 'vitest'

// Rule: with the renderer switch on, a canvas module that fails to load shows
// the error banner, and nothing waits for it for ever: focusing the source word
// gives up once the load has failed. Its own file, so the module fails here alone.

const chainable: unknown = new Proxy({}, {
  get: (_t, prop) => prop === 'graphData'
    ? (data?: unknown) => (data === undefined ? { nodes: [], links: [] } : chainable)
    : () => chainable,
})
vi.mock('3d-force-graph', () => ({ default: () => () => chainable }))

vi.mock('@/api/client', () => ({
  lookupWord: vi.fn(async () => ({
    word: 'fire',
    senses: [{
      synset_id: '1', pos: 'noun', definition: 'combustion',
      synonyms: [{ word: 'blaze', synset_id: '1' }],
      relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
    }],
  })),
  fetchForest: vi.fn(),
  fetchSavedForests: vi.fn(async () => []),
  streamForest: vi.fn(() => new Promise(() => {})),
  ApiError: class ApiError extends Error {},
  ForestError: class ForestError extends Error {},
}))

vi.mock('@/lib/strings', () => ({
  initStrings: vi.fn().mockResolvedValue(undefined),
  getString: vi.fn((id: string) => id),
}))

// A chunk that will not load, as when the deploy lost it.
vi.mock('./mf-canvas-graph', () => {
  throw new Error('chunk failed to load')
})

import { MfApp } from './mf-app'

let el: MfApp | null = null

afterEach(() => {
  el?.remove()
  el = null
  localStorage.removeItem('mf-canvas-graph')
  vi.restoreAllMocks()
})

const PENDING = Symbol('pending')
/** The promise's outcome after a few turns of the event loop, or PENDING. */
async function settled(p: Promise<unknown>): Promise<unknown> {
  const later = new Promise(r => setTimeout(() => r(PENDING), 20))
  return Promise.race([p.then(() => 'resolved', () => 'rejected'), later])
}

it('shows the banner, and focusing the source word gives up instead of waiting for ever', async () => {
  localStorage.setItem('mf-canvas-graph', '1')
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  el = new MfApp()
  document.body.appendChild(el)
  await el.updateComplete
  el.shadowRoot!.querySelector('mf-search-bar')!.dispatchEvent(new CustomEvent('mf-search', { detail: { word: 'fire' }, bubbles: true, composed: true }))
  await new Promise(r => setTimeout(r, 0))
  await el.updateComplete
  expect(el.shadowRoot!.querySelector('mf-canvas-graph')).not.toBeNull()
  expect(el.shadowRoot!.querySelector('mf-error-banner')?.message).toBe('graph-load-failed')
  expect(error).toHaveBeenCalled()
  const focus = (el as unknown as { focusSource(): Promise<void> }).focusSource()
  expect(await settled(focus)).toBe('resolved')
})
