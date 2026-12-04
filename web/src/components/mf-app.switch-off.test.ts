import { it, expect, vi, afterEach } from 'vitest'

// Rule: with the renderer switch off (the default), the canvas graph's module is
// never loaded. This file is its own module graph, so the count below starts at
// zero and sees the first load, whatever any other test file loads.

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

const canvasGraphLoads = vi.hoisted(() => ({ count: 0 }))
vi.mock('./mf-canvas-graph', () => {
  canvasGraphLoads.count++
  return {}
})

import { MfApp } from './mf-app'

let el: MfApp | null = null

afterEach(() => {
  el?.remove()
  el = null
})

it('draws the graph with the old renderer and never loads the canvas one', async () => {
  localStorage.removeItem('mf-canvas-graph')
  el = new MfApp()
  document.body.appendChild(el)
  await el.updateComplete
  el.shadowRoot!.querySelector('mf-search-bar')!.dispatchEvent(new CustomEvent('mf-search', { detail: { word: 'fire' }, bubbles: true, composed: true }))
  await new Promise(r => setTimeout(r, 0))
  await el.updateComplete
  expect(el.shadowRoot!.querySelector('mf-force-graph')).not.toBeNull()
  expect(el.shadowRoot!.querySelector('mf-canvas-graph')).toBeNull()
  expect(canvasGraphLoads.count).toBe(0)
})
