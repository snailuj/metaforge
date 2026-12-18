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
  onStringsLoaded: () => () => {},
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
  vi.unstubAllGlobals()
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

describe('mf-app header height', () => {
  // Rule: everything placed under the header moves down with it when it grows
  // (a search that wraps on a narrow phone or a zoomed page), so nothing hides behind it.
  it('publishes the header\'s real height, and the graph on a phone frames clear of it', async () => {
    const observers: Array<{ cb: () => void; observed: Element[] }> = []
    vi.stubGlobal('ResizeObserver', class {
      observed: Element[] = []
      constructor(public cb: () => void) { observers.push(this) }
      observe(el: Element) { this.observed.push(el) }
      unobserve() {}
      disconnect() { this.observed = [] }
    })
    ;(window as any).happyDOM.setViewport({ width: 390, height: 844 })
    const el = await open()
    const bar = header(el)
    let height = 56
    vi.spyOn(bar, 'getBoundingClientRect').mockImplementation(() => ({ top: 0, bottom: height, height, left: 0, right: 390, width: 390, x: 0, y: 0, toJSON() {} }) as DOMRect)
    const watcher = observers.find(o => o.observed.includes(bar))
    expect(watcher).toBeDefined()
    watcher!.cb()
    await settle(el)
    expect(el.style.getPropertyValue('--header-block-size')).toBe('56px')
    const cover = () => (el.shadowRoot!.querySelector('mf-force-graph') as any).cover
    expect(cover().top).toBe(56)

    height = 90 // the search wrapped onto a second line
    watcher!.cb()
    await settle(el)
    expect(el.style.getPropertyValue('--header-block-size')).toBe('90px')
    expect(cover().top).toBe(90)
  })

  // Rule: what sits under the header is placed from its height, never from a fixed offset.
  it('places the filters, the Undo slot, the alert and both side panels from the header height', async () => {
    const { MfResultsPanel } = await import('./mf-results-panel')
    const { MfForestPanel } = await import('./mf-forest-panel')
    const cssOf = (c: { styles: unknown }) => (c.styles as { cssText: string }).cssText.replace(/\/\*[\s\S]*?\*\//g, '')
    const ruleBody = (css: string, sel: string) => [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter(m => m[1].trim() === sel).map(m => m[2]).join(';')
    const app = cssOf(MfApp)
    expect(ruleBody(app, '.rarity-filters')).toMatch(/top:\s*calc\(var\(--header-block-size\)/)
    expect(ruleBody(app, '.banner-container')).toMatch(/top:\s*var\(--header-block-size\)/)
    expect(app).toMatch(/--recentre-slot-top:\s*calc\(var\(--header-block-size\)/)
    expect(app).toMatch(/--header-block-size:\s*3\.5rem/) // the first frame, before the header is measured
    expect(ruleBody(cssOf(MfResultsPanel), ':host')).toMatch(/top:\s*calc\(var\(--header-block-size, 3\.5rem\)/)
    expect(ruleBody(cssOf(MfForestPanel), ':host')).toMatch(/top:\s*calc\(var\(--header-block-size, 3\.5rem\)/)
    expect(ruleBody(cssOf(MfForestPanel), ':host')).toMatch(/max-height:\s*calc\(100% - var\(--header-block-size, 3\.5rem\)/)
  })
})

describe('mf-app front page', () => {
  type Start = (el: MfApp) => Promise<void>
  const fromStates: Array<[string, string, Start, Start | null, (el: MfApp) => void]> = [
    ['a graph with an opened word', '#', async el => {
      await search(el, 'fire')
      await click(el, 'blaze')
    }, null, el => {
      expect(central(el)).toBe('fire')
      expect(expandedIds(el)).toEqual(['fire', 'blaze'])
      expect(ids(el)).toContain('b9')
      expect(location.hash).toBe('#/word/fire?open=blaze')
    }],
    ['a search still on its way over a graph', '#', async el => {
      await search(el, 'fire')
      const gate = holdLookups()
      gate.hold('water')
      fire(searchBar(el), 'mf-search', { word: 'water' })
      await turns(el)
      expect((el as any).appState).toBe('loading')
      ;(el as any).gate = gate
    }, async el => { (el as any).gate.release() }, el => {
      expect(central(el)).toBe('fire')
      expect(location.hash).toBe('#/word/fire')
    }],
    ['a failed search over a graph', '#', async el => {
      await search(el, 'fire')
      vi.mocked(lookupWord).mockRejectedValueOnce(new ApiError('gone', 404))
      await search(el, 'nosuch')
      expect((el as any).appState).toBe('error')
    }, null, el => {
      expect(central(el)).toBe('fire')
      expect((el as any).appState).toBe('ready')
      expect(location.hash).toBe('#/word/fire')
    }],
    // A view still being rebuilt from a link is not kept half-built: Back replays the link whole.
    ['a link still replaying', '#/word/fire?open=blaze,flame', async el => {
      expect(expandedIds(el)).toEqual(['fire', 'blaze'])
      expect((el as any).replaying).toBe(true)
    }, async el => { (el as any).gate.release() }, el => {
      expect(expandedIds(el)).toEqual(['fire', 'blaze', 'flame'])
      expect(location.hash).toBe('#/word/fire?open=blaze,flame')
    }],
  ]

  // Rule: following the home link from any state shows the empty front page, and Back returns to the view left.
  it.each(fromStates)('following the home link from %s shows the front page, and Back returns', async (_name, hash, start, release, expectBack) => {
    const gate = holdLookups()
    gate.hold('b9') // blaze's nearby word: a link replay waits on it before opening flame
    const el = await open(hash, { wait: false })
    if (hash === '#') gate.release()
    ;(el as any).gate ??= gate
    await start(el)
    const entries = fakeHistory.entries.length
    expect(header(el).current).toBe(false) // a clean baseline: not on the front page yet

    await pressHome(el)
    expectFrontPage(el)
    expect(fakeHistory.entries.length).toBe(entries + 1) // the front page has its own entry

    await release?.(el) // whatever was on its way lands late
    await flush(el)
    expectFrontPage(el)

    gate.release()
    await back(el)
    expect((el as any).appState).toBe('ready')
    expect(header(el).current).toBe(false)
    expectBack(el)
  })

  // Rule: Back returns to the view left as it was, without looking anything up again; Forward returns to the front page.
  it('restores the view left without new lookups, and Forward goes back to the front page', async () => {
    const el = await open()
    await search(el, 'fire')
    await click(el, 'blaze')
    await pressHome(el)
    vi.mocked(lookupWord).mockClear()
    await back(el)
    expect(expandedIds(el)).toEqual(['fire', 'blaze'])
    expect(lookupWord).not.toHaveBeenCalled()
    await forward(el)
    expectFrontPage(el)
    await back(el)
    expect(expandedIds(el)).toEqual(['fire', 'blaze'])
    expect(lookupWord).not.toHaveBeenCalled()
  })

  // Rule: going to the front page stops everything still loading for the view left.
  it('stops a forest being forged and the nearby words still loading', async () => {
    let signal: AbortSignal | undefined
    vi.mocked(streamForest).mockImplementation((_w, _h, _on, s) => { signal = s; return new Promise(() => {}) })
    const gate = holdLookups()
    gate.hold('flame') // the nearby words come in one request, so none of them lands
    const el = await open()
    fire(searchBar(el), 'mf-search', { word: 'fire' })
    await turns(el)
    expect(central(el)).toBe('fire')
    fire(el.shadowRoot!.querySelector('mf-forest-panel'), 'mf-forest-event', { type: 'forge' })
    await turns(el)
    expect(signal?.aborted).toBe(false)
    expect(isBusy((el as any).progress)).toBe(true)

    await pressHome(el)
    expectFrontPage(el)
    expect(signal!.aborted).toBe(true)
    gate.release()
    await flush(el)
    expectFrontPage(el) // the nearby words that land late are not drawn
  })

  // Rule: on the front page already, the link does nothing: no lookup, no history entry, no change.
  it('does nothing when the front page already shows', async () => {
    const el = await open()
    expect((el as any).appState).toBe('idle')
    const entries = fakeHistory.entries.length
    await pressHome(el)
    expect(fakeHistory.entries.length).toBe(entries)
    expect(lookupWord).not.toHaveBeenCalled()
    expect((el as any).appState).toBe('idle')

    await search(el, 'fire')
    await pressHome(el)
    const afterFirst = fakeHistory.entries.length
    await pressHome(el) // the same press again
    expect(fakeHistory.entries.length).toBe(afterFirst)
    expectFrontPage(el)
  })

  // Rule: a search started from the front page and abandoned leaves no extra entry behind.
  it('goes back to the front page from a first search without adding an entry', async () => {
    const gate = holdLookups()
    gate.hold('fire')
    const el = await open()
    const entries = fakeHistory.entries.length
    fire(searchBar(el), 'mf-search', { word: 'fire' })
    await turns(el)
    expect((el as any).appState).toBe('loading')
    homeLink(el).click()
    await turns(el)
    gate.release()
    await flush(el)
    expect((el as any).appState).toBe('idle')
    expect(data(el).nodes).toEqual([])
    expect(searchBar(el).value).toBe('')
    expect(fakeHistory.entries.length).toBe(entries)
  })

  // Rule: an address that means the front page, typed or reached by Back or Forward, shows it.
  it.each(['#/', '#'])('shows the front page when the address is typed as %s', async typed => {
    const el = await open()
    await search(el, 'fire')
    await click(el, 'blaze')
    const entries = fakeHistory.entries.length
    history.pushState(null, '', typed) // the browser's own entry for a typed address
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush(el)
    expect((el as any).appState).toBe('idle')
    expect(data(el).nodes).toEqual([])
    expect(searchBar(el).value).toBe('')
    expect(location.hash).toBe(typed === '#' ? '' : typed) // the app writes no address of its own
    expect(fakeHistory.entries.length).toBe(entries + 1)
    await back(el)
    expect(expandedIds(el)).toEqual(['fire', 'blaze'])
  })

  // Rule: Back to the visit's first entry, which had no address, shows the front page; Forward brings the graph back.
  it('shows the front page on Back to the first entry of the visit', async () => {
    const el = await open('#')
    await search(el, 'fire')
    await back(el)
    expect((el as any).appState).toBe('idle')
    expect(data(el).nodes).toEqual([])
    expect(searchBar(el).value).toBe('')
    await forward(el)
    expect(central(el)).toBe('fire')
  })
})
