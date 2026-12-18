import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { LookupResult } from '@/types/api'

// The header bar and the front page it links to. Its own file: the client,
// strings and graph element are mocked as in mf-app.deep-link.test.ts.

vi.mock('@/api/client', async () => {
  const { lookupsFrom } = await import('@/fixtures/lookups-from')
  const lookupWord = vi.fn()
  return {
    lookupWord,
    lookupWords: vi.fn(lookupsFrom(w => lookupWord(w))),
    MAX_LOOKUP_WORDS: 100,
    fetchForest: vi.fn(),
    fetchSavedForests: vi.fn(),
    fetchSavedForest: vi.fn(),
    streamForest: vi.fn(),
    ApiError: class ApiError extends Error {
      constructor(message: string, public status: number) { super(message) }
    },
    ForestError: class ForestError extends Error {
      constructor(public kind: string, public status: number, public retryAfterSeconds: number | null = null) { super(kind) }
    },
  }
})

vi.mock('@/lib/timing', () => ({ startTimer: () => () => {} }))

vi.mock('./mf-force-graph', () => {
  class StubGraph extends HTMLElement {
    updateComplete = Promise.resolve(true)
    private held: unknown
    get graphData() { return this.held }
    set graphData(v: unknown) { this.held = v }
    focusNode() { return true }
    frameWords(ids: string[]) { return ids.length > 1 }
    homeCandidateId: string | null = null
    loadingIds: ReadonlySet<string> = new Set()
  }
  if (!customElements.get('mf-force-graph')) customElements.define('mf-force-graph', StubGraph)
  return { MfForceGraph: StubGraph }
})

vi.mock('@/lib/strings', () => ({
  initStrings: vi.fn().mockResolvedValue(undefined),
  getString: vi.fn((id: string) => id),
}))

import { MfApp } from './mf-app'
import { MfNavHeader } from './mf-nav-header'
import { lookupWord, streamForest, fetchSavedForests, ApiError } from '@/api/client'
import { isBusy } from '@/progress/model'
import { installFakeHistory } from './testing/fake-history'

const word = (w: string, synonyms: string[]): LookupResult => ({
  word: w,
  senses: [{
    synset_id: `${w}-s`, pos: 'noun', definition: w,
    synonyms: synonyms.map(x => ({ word: x, synset_id: `${x}-s` })),
    relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
  }],
})
const range = (p: string, n: number) => Array.from({ length: n }, (_, i) => `${p}${i + 1}`)

// blaze has more words than its glimpse shows, so b9 appears only once blaze is opened.
const dict: Record<string, LookupResult> = {
  fire: word('fire', ['blaze', 'flame']),
  blaze: word('blaze', range('b', 9)),
  flame: word('flame', range('f', 2)),
  water: word('water', ['rain', 'sea']),
}

async function settle(el: MfApp): Promise<void> {
  await new Promise(r => setTimeout(r, 0))
  await el.updateComplete
}
/** Turns until the app is calm: no replay running and nothing loading. */
async function flush(el: MfApp): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await settle(el)
    if (i >= 5 && !(el as any).replaying && !isBusy((el as any).progress)) break
  }
}
const turns = async (el: MfApp) => { for (let i = 0; i < 30; i++) await settle(el) }

/** Holds the lookups of the named words until released; the rest answer at once. */
function holdLookups() {
  const held = new Map<string, Promise<void>>()
  const releases: Array<() => void> = []
  vi.mocked(lookupWord).mockImplementation(async w => {
    await held.get(w)
    return dict[w] ?? word(w, [])
  })
  return {
    hold: (...ws: string[]) => {
      let open!: () => void
      const gate = new Promise<void>(r => { open = r })
      releases.push(open)
      for (const w of ws) held.set(w, gate)
    },
    release: () => { held.clear(); for (const r of releases.splice(0)) r() },
  }
}

const data = (el: MfApp) => (el as any).graphData as { nodes: Array<{ id: string; relationType: string }> }
const ids = (el: MfApp) => data(el).nodes.map(n => n.id).sort()
const central = (el: MfApp) => data(el).nodes.find(n => n.relationType === 'central')?.id
const expandedIds = (el: MfApp) => [...(el as any).expanded.keys()]
const header = (el: MfApp) => el.shadowRoot!.querySelector('mf-nav-header') as MfNavHeader
const homeLink = (el: MfApp) => header(el).shadowRoot!.querySelector<HTMLAnchorElement>('a.home')!
const searchBar = (el: MfApp) => el.shadowRoot!.querySelector('mf-search-bar') as HTMLElement & { value: string }
const fire = (target: Element | null, type: string, detail: unknown) =>
  target!.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }))

async function search(el: MfApp, w: string): Promise<void> {
  fire(searchBar(el), 'mf-search', { word: w })
  await flush(el)
}
async function click(el: MfApp, id: string): Promise<void> {
  fire(el.shadowRoot!.querySelector('mf-force-graph'), 'mf-node-select', data(el).nodes.find(n => n.id === id))
  await flush(el)
}
async function pressHome(el: MfApp): Promise<void> {
  homeLink(el).click()
  await flush(el)
}

let fakeHistory: ReturnType<typeof installFakeHistory>
const mounted: MfApp[] = []
/** Mounts on an address with a browser-like history; `wait` false returns while a link still replays. */
async function open(hash = '#', { wait = true } = {}): Promise<MfApp> {
  history.replaceState(null, '', hash)
  fakeHistory = installFakeHistory()
  const el = new MfApp()
  document.body.appendChild(el)
  mounted.push(el)
  if (wait) await flush(el)
  else await turns(el)
  return el
}
async function back(el: MfApp): Promise<void> { history.back(); await flush(el) }
async function forward(el: MfApp): Promise<void> { history.forward(); await flush(el) }

/** The empty front page, every part of it, and nothing left loading underneath. */
function expectFrontPage(el: MfApp): void {
  expect((el as any).appState).toBe('idle')
  expect(data(el).nodes).toEqual([])
  expect((el as any).result).toBeNull()
  expect(searchBar(el).value).toBe('')
  expect(el.shadowRoot!.querySelector('.status-message')!.textContent).toContain('status-idle')
  expect(el.shadowRoot!.querySelector('mf-forest-panel')).toBeNull()
  expect(el.shadowRoot!.querySelector('.link-button')).toBeNull()
  expect(el.shadowRoot!.querySelector('mf-error-banner')).toBeNull()
  expect(isBusy((el as any).progress)).toBe(false)
  expect(header(el).current).toBe(true)
  expect(location.hash).toBe('#/')
}

beforeEach(() => {
  vi.mocked(lookupWord).mockReset()
  vi.mocked(lookupWord).mockImplementation(async w => dict[w] ?? word(w, []))
  vi.mocked(streamForest).mockReset()
  vi.mocked(fetchSavedForests).mockReset().mockResolvedValue([])
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'debug').mockImplementation(() => {})
})

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove()
  fakeHistory?.restore()
  vi.restoreAllMocks()
  ;(window as any).happyDOM.setViewport({ width: 1024, height: 768 })
  history.replaceState(null, '', '#')
})

describe('mf-app header', () => {
  // Rule: the header holds the link to the front page, the search box with its link control, and the source link.
  it('holds the front-page link, the search with its link control and the source link', async () => {
    const el = await open()
    await search(el, 'fire')
    const bar = header(el)
    expect(bar).not.toBeNull()
    expect(bar.shadowRoot!.querySelector('header a.home')).not.toBeNull()
    expect(searchBar(el).closest('mf-nav-header')).toBe(bar)
    expect(el.shadowRoot!.querySelector('.link-button')!.closest('mf-nav-header')).toBe(bar)
    const source = el.shadowRoot!.querySelector('a.source-link')!
    expect(source.closest('mf-nav-header')).toBe(bar)
    expect(source.getAttribute('slot')).toBe('end')
  })

  // Rule: on a phone the source link keeps its place at the foot of the page, so the search keeps its width.
  it('keeps the source link out of the header on a phone, and brings it back on a wide screen', async () => {
    ;(window as any).happyDOM.setViewport({ width: 390, height: 844 })
    const el = await open()
    const source = () => el.shadowRoot!.querySelector('a.source-link')!
    expect(header(el)).not.toBeNull()
    expect(source()).not.toBeNull()
    expect(source().closest('mf-nav-header')).toBeNull()
    expect(source().hasAttribute('slot')).toBe(false)
    ;(window as any).happyDOM.setViewport({ width: 1024, height: 768 })
    window.dispatchEvent(new Event('resize'))
    await settle(el)
    expect(source().closest('mf-nav-header')).toBe(header(el))
  })

  // Rule: the link names the front page in plain words, and is marked as the current page only there.
  it('names the front page and marks it current only while it shows', async () => {
    const el = await open()
    expect(header(el).name).toBe('nav-home')
    expect(header(el).label).toBe('nav-home-label')
    expect(header(el).current).toBe(true)
    await search(el, 'fire')
    expect(header(el).current).toBe(false)
  })
})
