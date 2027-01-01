import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { LookupResult, ForestResponse } from '@/types/api'

// Rules for the address-bar recipe: the bar always holds a link that rebuilds the
// graph on screen, and opening such a link rebuilds it without spending on a forest.
// Its own file: the client, strings and graph element are mocked as in mf-app.test.ts.

// lookupWords answers through lookupWord, so these tests stub one word at a time.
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
      constructor(public kind: string, public status: number, public retryAfterSeconds: number | null = null, public alternatives: unknown = null) { super(kind) }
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
import { lookupWord, fetchForest, fetchSavedForests, fetchSavedForest, streamForest, ForestError } from '@/api/client'
import { isBusy } from '@/progress/model'
import patienceFixture from '@/fixtures/forest-patience.json'

const word = (w: string, synonyms: string[], rel: Partial<Record<'hypernyms' | 'hyponyms', string[]>> = {}): LookupResult => ({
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

// A search shows each synonym's first 3 synonyms in full (the glimpse); b9 and
// b1a appear only once blaze or b1 is opened by a click.
const dict: Record<string, LookupResult> = {
  fire: word('fire', ['blaze', 'flame'], { hypernyms: ['heat'], hyponyms: ['bonfire'] }),
  blaze: word('blaze', range('b', 9)),
  flame: word('flame', range('f', 2)),
  b1: word('b1', ['b1a', 'b1b']),
  f1: word('f1', range('g', 10)), // wider than a glimpse shows: g10 appears only if f1 is opened
  water: word('water', ['blaze', 'flame']),
}

const savedForest = (id: number): ForestResponse => ({ ...(patienceFixture as ForestResponse), source: 'fire', id })

async function settle(el: MfApp): Promise<void> {
  await new Promise(r => setTimeout(r, 0))
  await el.updateComplete
}
/** Turns until the app is calm: no replay running and nothing loading, however slow the lookups. */
async function flush(el: MfApp): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await settle(el)
    if (i >= 5 && !(el as any).replaying && !isBusy((el as any).progress)) break
  }
}
/** Lookups that answer after a real delay, so glimpses are still arriving when a replay starts. */
const slowLookups = () => vi.mocked(lookupWord).mockImplementation(async w => {
  await new Promise(r => setTimeout(r, 4))
  return dict[w] ?? word(w, [])
})

const graphEl = (el: MfApp) => el.shadowRoot!.querySelector('mf-force-graph') as HTMLElement
const data = (el: MfApp) => (el as any).graphData as { nodes: Array<{ id: string; relationType: string }>; links: Array<{ source: any; target: any; relationType: string }> }
const ids = (el: MfApp) => data(el).nodes.map(n => n.id).sort()
const central = (el: MfApp) => data(el).nodes.find(n => n.relationType === 'central')?.id
const endpoint = (e: any) => (typeof e === 'string' ? e : e.id)
const linkKeys = (el: MfApp) => data(el).links.map(l => `${endpoint(l.source)}>${endpoint(l.target)}:${l.relationType}`).sort()
const toastText = (el: MfApp) => el.shadowRoot!.querySelector('mf-toast')!.shadowRoot!.querySelector('.toast')!.textContent

async function search(el: MfApp, w: string): Promise<void> {
  el.shadowRoot!.querySelector('mf-search-bar')!.dispatchEvent(new CustomEvent('mf-search', { detail: { word: w }, bubbles: true, composed: true }))
  await flush(el)
}
async function click(el: MfApp, id: string): Promise<void> {
  const node = data(el).nodes.find(n => n.id === id)!
  graphEl(el).dispatchEvent(new CustomEvent('mf-node-select', { detail: node, bubbles: true, composed: true }))
  await flush(el)
}
async function goHome(el: MfApp, id: string): Promise<void> {
  graphEl(el).dispatchEvent(new CustomEvent('mf-node-home', { detail: { id }, bubbles: true, composed: true }))
  await flush(el)
}
async function mount(hash = '#'): Promise<MfApp> {
  history.replaceState(null, '', hash)
  const el = new MfApp()
  document.body.appendChild(el)
  await flush(el)
  return el
}

const mounted: MfApp[] = []
const open = async (hash?: string) => { const el = await mount(hash); mounted.push(el); return el }

beforeEach(() => {
  vi.mocked(lookupWord).mockReset()
  vi.mocked(lookupWord).mockImplementation(async w => dict[w] ?? word(w, []))
  vi.mocked(fetchForest).mockReset()
  vi.mocked(streamForest).mockReset()
  vi.mocked(fetchSavedForests).mockReset().mockResolvedValue([])
  vi.mocked(fetchSavedForest).mockReset()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'debug').mockImplementation(() => {})
})

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove()
  vi.restoreAllMocks()
  history.replaceState(null, '', '#')
})

describe('mf-app deep links: the address bar', () => {
  // The bar holds the recipe for the graph on screen: first word, opened words in click order, then home.
  it('keeps up with a search, clicks and a home move', async () => {
    const el = await open()
    await search(el, 'fire')
    expect(location.hash).toBe('#/word/fire')
    await click(el, 'b1')
    await click(el, 'flame')
    expect(location.hash).toBe('#/word/fire?open=b1,flame')
    await goHome(el, 'f1')
    expect(location.hash).toBe('#/word/f1?from=fire&open=b1,flame')
  })

  // Only a search or a home move makes a Back entry; clicking a word and changing a filter do not.
  it('writes clicks and filter changes without adding a history entry', async () => {
    const el = await open()
    await search(el, 'fire')
    const entries = history.length
    await click(el, 'blaze')
    expect(location.hash).toBe('#/word/fire?open=blaze')
    el.shadowRoot!.querySelector('mf-results-panel')!.dispatchEvent(new CustomEvent('mf-relations-change', {
      detail: { hidden: new Set(['hypernym', 'similar']) }, bubbles: true, composed: true,
    }))
    ;(el as any).showRare = false
    await flush(el)
    expect(location.hash).toBe('#/word/fire?open=blaze&hide=broader,similar,rare')
    expect(history.length).toBe(entries)
  })

  // A forest on screen is named by its saved id; clearing it by a new search leaves the link plain.
  it('names the forest on screen and drops it when a new word is searched', async () => {
    vi.mocked(streamForest).mockImplementation(async (_w, _h, onEvent) => { onEvent({ type: 'done', forest: savedForest(9) }) })
    const el = await open()
    await search(el, 'fire')
    el.shadowRoot!.querySelector('mf-forest-panel')!.dispatchEvent(new CustomEvent('mf-forest-event', { detail: { type: 'forge' }, bubbles: true, composed: true }))
    await flush(el)
    expect(location.hash).toBe('#/word/fire?forest=9')
    await search(el, 'water')
    expect(location.hash).toBe('#/word/water')
  })

  // The copy-link control reads the same recipe the bar holds, as a full address.
  it('offers the whole address of the link on screen', async () => {
    const el = await open()
    await search(el, 'fire')
    await click(el, 'blaze')
    expect(el.currentLinkUrl()).toBe(`${location.origin}${location.pathname}${location.search}#/word/fire?open=blaze`)
  })
})

describe('mf-app deep links: opening a link', () => {
  const shape = (el: MfApp) => ({ ids: ids(el), links: linkKeys(el), home: central(el) })

  // Opening the link the address bar shows rebuilds the same words, links and home.
  it('Opening the link the address bar shows rebuilds the same words, links and home', async () => {
    const first = await open()
    await search(first, 'fire')
    await click(first, 'b1') // a word only a glimpse of blaze put on the graph
    await click(first, 'flame')
    await goHome(first, 'f1') // never clicked: the home move does not open it
    const link = location.hash
    expect(link).toBe('#/word/f1?from=fire&open=b1,flame')
    const before = shape(first)
    expect(before.ids).toEqual(expect.arrayContaining(['b1a', 'b1b', 'f1']))
    expect(before.ids).not.toContain('g10') // f1 was only made home, never opened, so only its glimpse shows
    first.remove()

    slowLookups()
    const second = await open(link)
    expect(shape(second)).toEqual(before)
    expect(location.hash).toBe(link)
  })

  // A word the thesaurus no longer connects is skipped, the rest still open, and the visitor is told.
  it('skips a listed word that is not on the graph, opens the rest and shows a toast', async () => {
    const el = await open('#/word/fire?open=nosuch,blaze')
    expect(ids(el)).toContain('b9') // blaze was opened
    expect(toastText(el)).toBe('deep-link-words-missing')
    expect(location.hash).toBe('#/word/fire?open=blaze')
  })

  // A link that loses nothing says nothing.
  it('shows no toast when every word comes back', async () => {
    const el = await open('#/word/fire?open=blaze')
    expect(toastText(el)).toBe('')
  })

  // Opening a link never asks the model for a forest, whatever the link holds.
  it('never starts a forest while opening, and opens the saved one by id', async () => {
    vi.mocked(fetchSavedForest).mockResolvedValue(savedForest(7))
    vi.mocked(fetchSavedForests).mockResolvedValue([{ ...savedForest(8) }, { ...savedForest(7) }])
    const el = await open('#/word/fire?open=blaze&forest=7')
    expect(streamForest).not.toHaveBeenCalled()
    expect(fetchForest).not.toHaveBeenCalled()
    expect(fetchSavedForest).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchSavedForest).mock.calls[0][0]).toBe(7)
    const forest = (el as any).forestState
    expect(forest.content).toMatchObject({ kind: 'forest', response: { id: 7 } })
    expect(forest.maxHops).toBe(savedForest(7).max_hops)
    expect(forest.savedIndex).toBe(1) // Previous and Next start from the right place
    expect(location.hash).toBe('#/word/fire?open=blaze&forest=7')
    expect(toastText(el)).toBe('')
  })

  // The words offered when no new forest can be made are links of this kind.
  it('opens a suggested word with its stored forest, asking for no new one', async () => {
    const el = await open('#/word/fire')
    vi.mocked(streamForest).mockRejectedValue(new ForestError('not-stored', 503, null, { storedHops: [], suggestions: [{ word: 'water', forestId: 9 }] }))
    const panel = () => el.shadowRoot!.querySelector('mf-forest-panel')!.shadowRoot!
    panel().querySelector<HTMLButtonElement>('[data-testid="forest-primary"]')!.click()
    await flush(el)
    const link = panel().querySelector<HTMLAnchorElement>('[data-testid="forest-suggestions"] a')!
    expect(link.textContent).toBe('water')
    expect(streamForest).toHaveBeenCalledTimes(1)

    vi.mocked(fetchSavedForest).mockResolvedValue({ ...savedForest(9), source: 'water' })
    location.hash = link.getAttribute('href')!
    await flush(el)
    expect(central(el)).toBe('water')
    expect((el as any).forestState).toMatchObject({ word: 'water', request: { kind: 'idle' }, content: { kind: 'forest', response: { id: 9 } } })
    expect(vi.mocked(fetchSavedForest).mock.calls.map(c => c[0])).toEqual([9])
    expect(streamForest).toHaveBeenCalledTimes(1) // only the press that was refused
    expect(fetchForest).not.toHaveBeenCalled()
  })

  it('never starts a forest for a link without one', async () => {
    await open('#/word/fire?open=blaze')
    expect(streamForest).not.toHaveBeenCalled()
    expect(fetchForest).not.toHaveBeenCalled()
    expect(fetchSavedForest).not.toHaveBeenCalled()
  })

  // A forest that was removed leaves the graph as it was and says so.
  it('shows a toast and no forest when the saved forest is gone', async () => {
    vi.mocked(fetchSavedForest).mockResolvedValue(null)
    const el = await open('#/word/fire?forest=7')
    expect((el as any).forestState.content.kind).toBe('none')
    expect(toastText(el)).toBe('deep-link-forest-missing')
    expect(location.hash).toBe('#/word/fire')
  })

  // The filters in a link are the ones applied, and a link without any means the defaults.
  it('applies the filters the link holds', async () => {
    const el = await open('#/word/fire?hide=narrower,rare')
    expect([...(el as any).hiddenRelations].sort()).toEqual(['hyponym'])
    expect((el as any).showRare).toBe(false)
    expect((el as any).showCommon).toBe(true)
    expect(location.hash).toBe('#/word/fire?hide=narrower,rare')
  })

  // A visitor who starts something else during the replay is not dragged back into the old link.
  it('stops replaying when a new search replaces the graph', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    vi.mocked(lookupWord).mockImplementation(async w => {
      if (w === 'blaze' || w === 'flame') await gate
      return dict[w] ?? word(w, [])
    })
    const el = await mount('#/word/fire?open=blaze,flame')
    mounted.push(el)
    expect(ids(el)).not.toContain('b9') // still waiting on blaze
    await search(el, 'water') // water also has blaze and flame on its graph
    release()
    await flush(el)
    expect(central(el)).toBe('water')
    expect(ids(el)).toContain('b1')
    expect(ids(el)).not.toContain('b9') // the old replay did not open blaze on the new graph
    expect(location.hash).toBe('#/word/water')
  })

  // A link written before the recipe existed opens as a plain search, as it always did.
  it('opens #/word/fire as a plain search', async () => {
    const entries = history.length
    const el = await open('#/word/fire')
    expect(history.length).toBe(entries)
    expect(ids(el)).toEqual(expect.arrayContaining(['fire', 'blaze', 'flame', 'heat', 'bonfire', 'b1', 'b8', 'f2']))
    expect(ids(el)).not.toContain('b9') // nothing was opened by a click
    expect(vi.mocked(lookupWord).mock.calls[0][0]).toBe('fire')
    expect(fetchSavedForest).not.toHaveBeenCalled()
    expect(location.hash).toBe('#/word/fire')
  })

  const tally = () => {
    const n: Record<string, number> = {}
    for (const [w] of vi.mocked(lookupWord).mock.calls) n[w] = (n[w] ?? 0) + 1
    return n
  }

  // Replaying a link looks each word up no more often than a person making the same clicks.
  it('makes no more lookups per word than the clicks it replays', async () => {
    slowLookups()
    const person = await open()
    await search(person, 'fire')
    await click(person, 'b1')
    await click(person, 'flame')
    const link = location.hash
    expect(link).toBe('#/word/fire?open=b1,flame')
    const byHand = tally()
    person.remove()

    vi.mocked(lookupWord).mockClear()
    const replayed = await open(link)
    expect(ids(replayed)).toEqual(expect.arrayContaining(['b1a', 'f1', 'f2'])) // both words really opened
    const byLink = tally()
    expect(byLink.b1).toBeGreaterThanOrEqual(1)
    expect(byLink.flame).toBeGreaterThanOrEqual(1)
    for (const [w, n] of Object.entries(byLink)) expect({ w, n }).toEqual({ w, n: Math.min(n, byHand[w] ?? 0) })
  })

  // A link whose first word cannot be looked up starts no lookups for the words it would open.
  it('looks up nothing more when the first word fails', async () => {
    vi.mocked(lookupWord).mockImplementation(async w => {
      if (w === 'nosuch') throw new Error('offline')
      return dict[w] ?? word(w, [])
    })
    await open('#/word/nosuch?open=blaze,flame')
    expect(Object.keys(tally())).toEqual(['nosuch'])
  })

  /** Holds the lookups of the named words until released; the rest answer at once. */
  const holdLookups = () => {
    const held = new Map<string, Promise<void>>()
    const releases: Array<() => void> = []
    vi.mocked(lookupWord).mockImplementation(async w => {
      await held.get(w)
      return dict[w] ?? word(w, [])
    })
    return {
      /** Returns a function that releases just these words. */
      hold: (...ws: string[]) => {
        let open!: () => void
        const gate = new Promise<void>(r => { open = r })
        releases.push(open)
        for (const w of ws) held.set(w, gate)
        return open
      },
      release: () => { held.clear(); for (const r of releases.splice(0)) r() },
    }
  }
  /** Mounts on a link and lets a few turns pass, without waiting for the replay to end. */
  const mountMidway = async (hash: string) => {
    history.replaceState(null, '', hash)
    const el = new MfApp()
    document.body.appendChild(el)
    mounted.push(el)
    await turns(el)
    return el
  }
  const turns = async (el: MfApp) => { for (let i = 0; i < 30; i++) await settle(el) }
  const expandedIds = (el: MfApp) => [...(el as any).expanded.keys()]
  const forge = (el: MfApp) => el.shadowRoot!.querySelector('mf-forest-panel')!.dispatchEvent(
    new CustomEvent('mf-forest-event', { detail: { type: 'forge' }, bubbles: true, composed: true }))

  // A forest the visitor forges while a link replays is the one left on screen.
  it('keeps a forest the visitor forges mid-replay', async () => {
    vi.mocked(streamForest).mockImplementation(async (_w, _h, onEvent) => { onEvent({ type: 'done', forest: savedForest(9) }) })
    let answer!: (f: ForestResponse) => void
    vi.mocked(fetchSavedForest).mockReturnValue(new Promise(r => { answer = r }))
    const el = await mountMidway('#/word/fire?open=blaze&forest=7')
    expect(fetchSavedForest).toHaveBeenCalled() // the replay is waiting on the link's forest
    forge(el)
    await turns(el)
    expect((el as any).forestState.content).toMatchObject({ kind: 'forest', response: { id: 9 } })
    answer(savedForest(7))
    await flush(el)
    expect((el as any).forestState.content).toMatchObject({ kind: 'forest', response: { id: 9 } })
    expect(location.hash).toBe('#/word/fire?open=blaze&forest=9')
  })

  // A home move the visitor makes while a link replays is not redone by the link's own home move.
  it('keeps a home move the visitor makes mid-replay', async () => {
    const gate = holdLookups()
    gate.hold('b9') // owed a glimpse once blaze opens: the replay waits for it before the home move
    const el = await mountMidway('#/word/f1?from=fire&open=blaze')
    expect(expandedIds(el)).toEqual(['fire', 'blaze'])
    expect(central(el)).toBe('fire')
    graphEl(el).dispatchEvent(new CustomEvent('mf-node-home', { detail: { id: 'flame' }, bubbles: true, composed: true }))
    await turns(el)
    expect(central(el)).toBe('flame')
    gate.release()
    await flush(el)
    expect(central(el)).toBe('flame')
    expect(location.hash).toBe('#/word/flame?from=fire&open=blaze')
  })

  const LINK = '#/word/fire?open=blaze,flame'
  const fireOn = (target: Element | null, type: string, detail: unknown) =>
    target!.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }))
  const node = (el: MfApp, id: string) => data(el).nodes.find(n => n.id === id)
  /** A visitor on the water view with a filter ticked, then a link pasted into the bar: the replay of LINK is midway. */
  const mountMidwayAfterWater = async () => {
    const el = await open('#/word/water')
    fireOn(el.shadowRoot!.querySelector('mf-results-panel'), 'mf-relations-change', { hidden: new Set(['hypernym', 'similar']) })
    await flush(el)
    const entry = { state: history.state, url: location.hash }
    expect(entry.url).toBe('#/word/water?hide=broader,similar')
    history.pushState(null, '', LINK)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await turns(el)
    return Object.assign(el, { waterEntry: entry })
  }
  const visitorMoves: Array<[string, () => Promise<MfApp>, (el: MfApp) => void | Promise<void>, string]> = [
    ['a click on a word', () => mountMidway(LINK), el => fireOn(graphEl(el), 'mf-node-select', node(el, 'heat')), '#/word/fire?open=blaze,heat'],
    ['a home move', () => mountMidway(LINK), el => fireOn(graphEl(el), 'mf-node-home', { id: 'heat' }), '#/word/heat?from=fire&open=blaze'],
    ['a search', () => mountMidway(LINK), el => fireOn(el.shadowRoot!.querySelector('mf-search-bar'), 'mf-search', { word: 'water' }), '#/word/water'],
    ['a double-click on a word', () => mountMidway(LINK), el => fireOn(graphEl(el), 'mf-node-navigate', { id: 'heat', word: 'heat' }), '#/word/heat'],
    ['a word chosen in the forest panel', () => mountMidway(LINK), el => fireOn(el.shadowRoot!.querySelector('mf-forest-panel'), 'mf-forest-lookup', { word: 'heat' }), '#/word/heat'],
    ['Back to a view held in memory', mountMidwayAfterWater, async el => {
      const { state, url } = (el as any).waterEntry
      history.replaceState(state, '', url) // what the browser does before it fires popstate
      window.dispatchEvent(new PopStateEvent('popstate', { state }))
      window.dispatchEvent(new HashChangeEvent('hashchange'))
      await turns(el)
      // The restored view swaps the graph at once, but the stalled replay still holds the bar until it is stopped.
      expect(location.hash).toBe('#/word/water')
    }, '#/word/water'],
  ]
  // Every move the visitor makes while a link replays stops it: the rest of the link is not
  // applied, even while the visitor's own lookup is still on its way, and the bar ends up
  // holding the visitor's own view, not the incoming link. (A forge is the same, above.)
  it.each(visitorMoves)('every visitor move stops the replay: %s', async (_name, start, move, expectedHash) => {
    const gate = holdLookups()
    const blazeGlimpse = gate.hold('b9') // owed once blaze opens: the replay waits here before flame
    const el = await start()
    expect(expandedIds(el)).toEqual(['fire', 'blaze']) // the replay is midway
    expect(location.hash).toBe(LINK) // and the bar holds the whole incoming link
    const visitorsWord = gate.hold('water', 'heat') // the visitor's own lookup is slower than the replay
    await move(el)
    await turns(el)
    blazeGlimpse()
    await turns(el)
    expect(expandedIds(el)).not.toContain('flame') // the replay did not go on to the link's next word
    visitorsWord()
    await flush(el)
    expect(expandedIds(el)).not.toContain('flame')
    expect(location.hash).toBe(expectedHash)
  })

  // A click that does nothing changes nothing: the home word's own click leaves the replay running.
  it('a click on the home word does not stop the replay', async () => {
    const gate = holdLookups()
    gate.hold('b9')
    const el = await mountMidway(LINK)
    expect(expandedIds(el)).toEqual(['fire', 'blaze'])
    fireOn(graphEl(el), 'mf-node-select', node(el, 'fire'))
    await turns(el)
    gate.release()
    await flush(el)
    expect(expandedIds(el)).toEqual(['fire', 'blaze', 'flame']) // the rest of the link still opened
    expect(location.hash).toBe(LINK)
  })

  // While a link replays, the address bar keeps the whole link, so a reload mid-replay loses nothing.
  it('leaves the incoming link in the bar until the replay ends', async () => {
    const gate = holdLookups()
    gate.hold('b9')
    const link = '#/word/fire?open=blaze,flame'
    const el = await mountMidway(link)
    expect(expandedIds(el)).toEqual(['fire', 'blaze']) // the root and one step have landed
    expect(location.hash).toBe(link)
    gate.release()
    await flush(el)
    expect(expandedIds(el)).toEqual(['fire', 'blaze', 'flame'])
    expect(location.hash).toBe(link)
  })

  // A second link that arrives mid-replay keeps its own whole link in the bar while it replays.
  it('keeps a second link whole in the bar while it replays', async () => {
    const gate = holdLookups()
    gate.hold('b9')
    const el = await mountMidway('#/word/fire?open=blaze,flame')
    expect(expandedIds(el)).toEqual(['fire', 'blaze'])
    gate.hold('flame') // water's glimpse of flame: the second replay waits for it
    const second = '#/word/water?open=flame'
    history.replaceState(null, '', second)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await turns(el)
    expect(central(el)).toBe('water')
    expect(expandedIds(el)).toEqual(['water'])
    expect(location.hash).toBe(second)
    gate.release()
    await flush(el)
    expect(expandedIds(el)).toEqual(['water', 'flame'])
    expect(location.hash).toBe(second)
  })

  // A pasted link whose first word fails stays in the bar; the bar never shows the old graph's recipe instead.
  it('keeps a pasted link in the bar when its first word fails', async () => {
    vi.mocked(lookupWord).mockImplementation(async w => {
      if (w === 'nosuch') throw new Error('offline')
      return dict[w] ?? word(w, [])
    })
    const el = await open('#/word/water?open=blaze')
    expect(location.hash).toBe('#/word/water?open=blaze')
    const pasted = '#/word/nosuch?open=flame'
    history.replaceState(null, '', pasted)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush(el)
    expect((el as any).appState).toBe('error')
    expect(location.hash).toBe(pasted)
  })

  // A recipe pasted into the address bar of a page already open rebuilds that recipe's graph.
  it('replays a recipe pasted into the bar of an open page', async () => {
    const el = await open('#/word/water')
    expect(central(el)).toBe('water')
    expect(ids(el)).not.toContain('b9')
    history.replaceState(null, '', '#/word/fire?open=blaze')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush(el)
    expect(central(el)).toBe('fire')
    expect(ids(el)).toContain('b9') // blaze was opened, as the recipe says
    expect(location.hash).toBe('#/word/fire?open=blaze')
  })

  // A saved forest comes back only for the word whose forests the panel lists, not for any word on the graph.
  it('treats a forest for another word on the graph as not brought back', async () => {
    vi.mocked(fetchSavedForest).mockResolvedValue({ ...savedForest(7), source: 'blaze' })
    const el = await open('#/word/fire?open=blaze&forest=7')
    expect(ids(el)).toContain('blaze') // its source is on the graph
    expect((el as any).forestState.word).toBe('fire')
    expect((el as any).forestState.content.kind).toBe('none')
    expect(toastText(el)).toBe('deep-link-forest-missing')
    expect(location.hash).toBe('#/word/fire?open=blaze')
  })

  // Typing the home word alone over its graph puts the graph's whole link back in the bar.
  it('writes the whole link when the bar is cut to the word on screen', async () => {
    const el = await open('#/word/fire?open=blaze')
    history.replaceState(null, '', '#/word/fire')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush(el)
    expect(ids(el)).toContain('b9') // the graph was kept, not searched afresh
    expect(location.hash).toBe('#/word/fire?open=blaze')
  })

  // Changing the hash by hand to the recipe already on screen starts nothing.
  it('does not replay a hash change that matches the graph on screen', async () => {
    const el = await open('#/word/fire?open=blaze')
    vi.mocked(lookupWord).mockClear()
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await flush(el)
    expect(vi.mocked(lookupWord)).not.toHaveBeenCalled()
  })
})
