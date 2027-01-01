import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import ftl from '../../../strings/v1/ui.en-GB.ftl?raw'
import type { ForestResponse } from '@/types/api'
import patience from '@/fixtures/forest-patience.json'
import { initStrings } from '@/lib/strings'
import { initialForestState, reduceForest, reduceForestApp, type AppForestEvent, type ForestEvent, type ForestState } from '@/forest/state'
import { MfForestPanel } from './mf-forest-panel'
import { pathKey, pathTarget } from '@/graph/forest'
const key = (id: string) => pathKey(forest.endpoints.find(e => e.id === id)!)
const pt = (id: string) => pathTarget(forest.endpoints.find(e => e.id === id)!)


const forest = patience as ForestResponse
const run = (s: ForestState, ...events: ForestEvent[]) => events.reduce(reduceForest, s)
const start = () => initialForestState('patience')
const loading = () => run(start(), { type: 'forge' })
const shown = () => { const s = loading(); return reduceForest(s, { type: 'settled', seq: s.seq, response: forest }) }
const failed = (s: ForestState, error: 'busy' | 'timeout' | 'not-configured' | 'invalid-word' | 'unknown-word' | 'failed' | 'network' | 'stored-unavailable', retryAfterSeconds: number | null = null) =>
  reduceForest(s, { type: 'failed', seq: s.seq, error, retryAfterSeconds })
// Fluent wraps placeables in bidi isolation marks; compare text without them.
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/[⁨⁩]/g, '').replace(/\s+/g, ' ').trim()

beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve(ftl) }))
  await initStrings()
  vi.unstubAllGlobals()
})

describe('MfForestPanel', () => {
  let el: MfForestPanel
  let events: AppForestEvent[]
  let lookups: string[]

  async function render(state: ForestState, lit: ReadonlySet<string> | null = null) {
    el.state = state
    el.lit = lit
    await el.updateComplete
  }
  const $ = <T extends Element = HTMLElement>(sel: string) => el.shadowRoot!.querySelector<T>(sel)
  const $$ = <T extends Element = HTMLElement>(sel: string) => [...el.shadowRoot!.querySelectorAll<T>(sel)]
  const primary = () => $<HTMLButtonElement>('[data-testid="forest-primary"]')!
  const items = () => $$('[data-testid="forest-item"]')

  beforeEach(async () => {
    events = []
    lookups = []
    el = new MfForestPanel()
    el.addEventListener('mf-forest-event', e => events.push((e as CustomEvent<AppForestEvent>).detail))
    el.addEventListener('mf-forest-lookup', e => lookups.push((e as CustomEvent<{ word: string }>).detail.word))
    document.body.appendChild(el)
    await render(start())
  })

  afterEach(() => el.remove())

  describe('controls', () => {
    it('labels the max steps select visibly, offers 1 to 5, and shows the current value', async () => {
      const select = $<HTMLSelectElement>('select')!
      const label = $<HTMLLabelElement>(`label[for="${select.id}"]`)
      expect(text(label)).toBe('Max steps')
      expect([...select.options].map(o => o.value)).toEqual(['1', '2', '3', '4', '5'])
      expect(select.value).toBe('3')
      expect(text(select.options[0])).toBe('1 step')
    })

    it('changing max steps emits set-max-hops', async () => {
      const select = $<HTMLSelectElement>('select')!
      select.value = '5'
      select.dispatchEvent(new Event('change'))
      expect(events).toEqual([{ type: 'set-max-hops', maxHops: 5 }])
    })

    it('the primary reads Forge with no forest, New forest with one, and Forging… in flight', async () => {
      expect(text(primary())).toBe('Forge')
      await render(shown())
      expect(text(primary())).toBe('New forest')
      await render(loading())
      expect(text(primary())).toBe('Forging…')
      expect(primary().getAttribute('aria-disabled')).toBe('true')
    })

    // Floor 12, at the control: repeated activation in flight issues nothing.
    it('the primary emits forge once, and nothing while a request is in flight', async () => {
      primary().click()
      expect(events).toEqual([{ type: 'forge' }])
      await render(loading())
      primary().click()
      primary().click()
      expect(events).toEqual([{ type: 'forge' }])
    })

    it('keeps the primary focusable while in flight (aria-disabled, not disabled)', async () => {
      await render(loading())
      expect(primary().hasAttribute('disabled')).toBe(false)
    })

    it('shows Cancel only in flight; pressing it emits cancel and returns focus to the primary', async () => {
      expect($('[data-testid="forest-cancel"]')).toBeNull()
      await render(loading())
      const cancel = $<HTMLButtonElement>('[data-testid="forest-cancel"]')!
      cancel.focus()
      cancel.click()
      expect(events).toEqual([{ type: 'cancel' }])
      await render(run(loading(), { type: 'cancel' }))
      expect($('[data-testid="forest-cancel"]')).toBeNull()
      expect(el.shadowRoot!.activeElement).toBe(primary())
    })

    it('offers Show on graph only while there is a forest, and emits its new value', async () => {
      expect($('input[type="checkbox"]')).toBeNull()
      await render(shown())
      const box = $<HTMLInputElement>('input[type="checkbox"]')!
      expect(box.checked).toBe(true)
      expect(text($(`label[for="${box.id}"]`))).toBe('Show on graph')
      box.checked = false
      box.dispatchEvent(new Event('change'))
      expect(events).toEqual([{ type: 'set-on-graph', onGraph: false }])
    })
  })

  describe('status and alerts', () => {
    it('keeps a polite status region and an alert region in the DOM in every state', async () => {
      for (const s of [start(), loading(), shown(), failed(loading(), 'timeout')]) {
        await render(s)
        expect($('[role="status"]')).not.toBeNull()
        expect($('[role="alert"]')).not.toBeNull()
      }
    })

    it('introduces the forge for the committed word before anything is forged, and not over a failure', async () => {
      expect(text($('[data-testid="forest-body"]'))).toContain('Grow fresh metaphors for “patience”')
      await render(failed(loading(), 'not-configured'))
      expect(text($('[data-testid="forest-body"]'))).toBe('')
    })

    it('announces loading, and says the current forest stays during a re-roll', async () => {
      await render(loading())
      expect(text($('[role="status"]'))).toBe('Forging metaphors for “patience”. This can take up to a minute.')
      await render(run(shown(), { type: 'forge' }))
      expect(text($('[role="status"]'))).toContain('The current one stays until it arrives.')
    })

    it('announces what was found, counting the live ones', async () => {
      await render(shown())
      expect(text($('[role="status"]'))).toBe('Found 9 metaphors for “patience”. 6 are live.')
    })

    // Floors 13 and 17: every failure says what happened and names the next action.
    it.each([
      ['invalid-word', null, '“patience” can’t be forged.', 'Look up a different word'],
      ['unknown-word', null, 'We don’t know “patience” yet', 'Try a word the thesaurus shows'],
      ['busy', 12, 'The forge is busy right now.', 'Try again in 12 seconds.'],
      ['busy', null, 'The forge is busy right now.', 'Try again in a moment.'],
      ['failed', null, 'couldn’t grow a forest', 'Try again'],
      ['not-configured', null, 'isn’t turned on for this server', 'Ask the site owner'],
      ['timeout', null, 'took too long', 'choose fewer steps'],
      ['stored-unavailable', null, 'That forest isn’t available right now.', 'Try another word'],
      ['network', null, 'Couldn’t reach the server.', 'Check your connection'],
    ] as const)('renders the %s failure in the alert region with its recovery', async (kind, seconds, what, next) => {
      await render(failed(loading(), kind, seconds))
      const alert = text($('[role="alert"]'))
      expect(alert).toContain(what)
      expect(alert).toContain(next)
      expect(alert).not.toContain('still shown')
    })

    it('says the last forest is still shown when a re-roll fails, and keeps the list', async () => {
      await render(failed(run(shown(), { type: 'forge' }), 'timeout'))
      expect(text($('[role="alert"]'))).toContain('Your last forest is still shown.')
      expect(items()).toHaveLength(9)
    })

    // Floor 18: an empty state says why and what to do next.
    it('explains an empty result and what to do next', async () => {
      const s = loading()
      const empty = { ...forest, nodes: [forest.nodes[0]], edges: [], endpoints: [], stats: { generated: 12, kept: 0, rejected: {} } }
      await render(reduceForest(s, { type: 'settled', seq: s.seq, response: empty }))
      const status = text($('[role="status"]'))
      expect(status).toContain('No metaphors passed the quality check for “patience”')
      expect(status).toContain('tried 12')
      expect(status).toContain('Press Forge to try again')
      expect(items()).toHaveLength(0)
    })

    it('announces a cancel, and whether the last forest is still shown', async () => {
      await render(run(loading(), { type: 'cancel' }))
      expect(text($('[role="status"]'))).toBe('Forging stopped.')
      await render(run(shown(), { type: 'forge' }, { type: 'cancel' }))
      expect(text($('[role="status"]'))).toBe('Forging stopped. Your last forest is still shown.')
    })
  })

  describe('endpoint list', () => {
    beforeEach(async () => { await render(shown()) })

    it('lists every endpoint in API order', () => {
      expect(items().map(i => text(i.querySelector('h3')))).toEqual(forest.endpoints.map(e => e.id))
    })

    it('shows the line, the path as words with each ground between them, and the score', () => {
      const keloid = items()[5]
      expect(text(keloid.querySelector('h3'))).toBe('keloid')
      expect(text(keloid.querySelector('.line'))).toBe(forest.endpoints[5].line)
      const steps = [...keloid.querySelectorAll('.path > li')]
      expect(steps.map(s => text(s.querySelector('.word')))).toEqual(['patience', 'scar tissue', 'hypertrophic scar', 'keloid'])
      expect(steps.map(s => text(s.querySelector('.ground-text')))).toEqual([
        'closes over damage and holds', 'thickens and stiffens over months', 'raised and thickened', '',
      ])
      expect(text(keloid.querySelector('.score'))).toContain('Score 7 out of 10')
    })

    it('drops the opening "source is endpoint" clause from a line', () => {
      expect(text(items()[0].querySelector('.line'))).toBe('Corroding quietly so the hull stayed sound.')
    })

    // Floor 5: live is text, not colour alone.
    it('marks Live in text at a score of 7 or more, and only then', () => {
      const live = items().map(i => text(i.querySelector('.live')).endsWith('Live'))
      expect(live).toEqual(forest.endpoints.map(e => e.score >= 7))
    })

    it('renders model text as text, never as markup', async () => {
      const hostile = '<img src=x onerror=alert(1)>'
      const evil: ForestResponse = {
        ...forest,
        endpoints: [{ ...forest.endpoints[0], line: hostile, grounds: [hostile], path: ['patience', 'sacrificial anode'] }],
      }
      const s = loading()
      await render(reduceForest(s, { type: 'settled', seq: s.seq, response: evil }))
      expect(el.shadowRoot!.querySelector('img')).toBeNull()
      expect(text(items()[0].querySelector('.line'))).toBe(hostile)
    })

    it('mouse hover on an item lights its path; leaving clears it; touch sets no hover', () => {
      const item = items()[3]
      item.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType: 'mouse' }))
      item.dispatchEvent(Object.assign(new Event('pointerleave'), { pointerType: 'mouse' }))
      item.dispatchEvent(Object.assign(new Event('pointerenter'), { pointerType: 'touch' }))
      expect(events).toEqual([
        { type: 'hover', target: pt('seed vault') },
        { type: 'hover', target: null },
      ])
    })

    it('focus inside an item lights its path; focus leaving clears it', () => {
      const button = items()[4].querySelector('button')!
      button.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      button.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      expect(events).toEqual([
        { type: 'focus', target: pt('varve') },
        { type: 'focus', target: null },
      ])
    })

    it('moving focus between controls of the same item keeps its path lit', () => {
      const [highlight, lookup] = [...items()[4].querySelectorAll('button')]
      highlight.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: lookup }))
      expect(events).toEqual([])
    })

    it('Highlight path toggles the selection and reflects it with aria-pressed', async () => {
      const toggle = () => items()[2].querySelector<HTMLButtonElement>('[data-testid="forest-highlight"]')!
      expect(toggle().getAttribute('aria-pressed')).toBe('false')
      toggle().click()
      expect(events).toEqual([{ type: 'select', target: pt('bog body') }])
      await render(run(shown(), { type: 'select', target: pt('bog body') }))
      expect(toggle().getAttribute('aria-pressed')).toBe('true')
    })

    it('Escape from the head controls clears the selection too', async () => {
      await render(run(shown(), { type: 'select', target: pt('bog body') }))
      $<HTMLSelectElement>('select')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }))
      expect(events).toEqual([{ type: 'select', target: null }])
    })

    it('Escape in the list clears the selection', async () => {
      await render(run(shown(), { type: 'select', target: pt('bog body') }))
      items()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(events).toEqual([{ type: 'select', target: null }])
    })

    it('Look up emits the endpoint word for a lookup', () => {
      items()[1].querySelector<HTMLButtonElement>('[data-testid="forest-lookup"]')!.click()
      expect(lookups).toEqual(['escapement'])
    })

    it('marks the items whose paths are lit', async () => {
      await render(shown(), new Set([key('seed vault'), key('controlled burn')]))
      expect(items().filter(i => i.hasAttribute('data-lit')).map(i => text(i.querySelector('h3')))).toEqual(['seed vault', 'controlled burn'])
    })
  })

  it('is a region landmark named by its heading', () => {
    const region = $('section[aria-labelledby]')!
    expect(text($(`#${region.getAttribute('aria-labelledby')}`))).toBe('Metaphor forest')
    expect(region.contains($('[data-testid="forest-primary"]'))).toBe(true)
  })

  describe('when no new forest can be made', () => {
    const four = ['anchor', 'tide pool', 'river', 'clock'].map((word, i) => ({ word, forestId: i + 8 }))
    const refused = (s: ForestState, error: 'not-stored' | 'no-new-forests', storedHops: number[], suggestions = four): ForestState =>
      reduceForestApp(s, { type: 'failed', seq: s.seq, error, retryAfterSeconds: null, alternatives: { storedHops, suggestions } })
    const asked = (maxHops: number) => run(start(), { type: 'set-max-hops', maxHops }, { type: 'forge' })
    const opened = () => reduceForestApp(start(), { type: 'opened', response: { ...forest, max_hops: 3 } })
    const reroll = (saved: ForestResponse[] = []) =>
      run(opened(), { type: 'saved-loaded', word: 'patience', maxHops: 3, forests: saved }, { type: 'forge' })
    const alert = () => $('[role="alert"]')!
    const message = () => text($('#forest-alert-text'))
    const links = () => [...alert().querySelectorAll('a')]
    const showStored = () => $<HTMLButtonElement>('[data-testid="forest-show-stored"]')

    it('not stored at all: says so, and links the suggested words to their stored forests', async () => {
      await render(refused(loading(), 'not-stored', []))
      expect(message()).toBe('There’s no forest for “patience” yet. Try one of these:')
      expect(links().map(a => [text(a), a.getAttribute('href')])).toEqual([
        ['anchor', '#/word/anchor?forest=8'], ['tide pool', '#/word/tide%20pool?forest=9'],
        ['river', '#/word/river?forest=10'], ['clock', '#/word/clock?forest=11'],
      ])
      expect(showStored()).toBeNull()
    })

    it('reads well with one suggestion and with none', async () => {
      await render(refused(loading(), 'not-stored', [], four.slice(0, 1)))
      expect(message()).toBe('There’s no forest for “patience” yet. Try this one:')
      await render(refused(loading(), 'not-stored', [], []))
      expect(text(alert())).toBe('There’s no forest for “patience” yet. Try another word.')
      expect(alert().querySelector('ul')).toBeNull()
    })

    it('stored at other steps: names both counts and offers the nearest, and only that', async () => {
      await render(refused(asked(5), 'not-stored', [1, 3]))
      expect(message()).toBe('There’s no 5-step forest for “patience” yet, but there is a 3-step one.')
      expect(text(showStored())).toBe('Show the 3-step forest')
      expect(links()).toEqual([])
      showStored()!.click()
      expect(events).toEqual([{ type: 'show-stored', maxHops: 3 }])
    })

    it('says it is getting the saved forest, not forging one', async () => {
      await render(reduceForestApp(refused(asked(5), 'not-stored', [3]), { type: 'show-stored', maxHops: 3 }))
      expect(text($('[role="status"]'))).toBe('Getting the saved forest…')
      expect(text(primary())).toBe('Forge')
      expect(primary().getAttribute('aria-disabled')).toBe('true')
    })

    it('puts the message away and frees Forge when the step count changes', async () => {
      await render(reduceForestApp(refused(asked(5), 'not-stored', [3]), { type: 'set-max-hops', maxHops: 4 }))
      expect(text(alert())).toBe('')
      expect(primary().getAttribute('aria-disabled')).toBe('false')
      primary().click()
      expect(events).toEqual([{ type: 'forge' }])
    })

    it('moves focus from a word to the primary when the ceiling lifts', async () => {
      const s = refused(loading(), 'not-stored', [])
      await render(s)
      links()[0].focus()
      await render(reduceForestApp(s, { type: 'ceiling-lifted', seq: s.seq }))
      expect(el.shadowRoot!.activeElement).toBe(primary())
    })

    it.each([
      ['no-new-forests', [3]],
      ['not-stored', [3]], // New forest at a step count with none stored: no new one either way
    ] as const)('over a shown forest (%s): no new ones, and the shown one stays with its list', async (error, storedHops) => {
      await render(refused(reroll(), error, [...storedHops]))
      expect(message()).toBe('We can’t make new forests right now. This one is still here. Or try another word:')
      expect(links()).toHaveLength(4)
      expect(items()).toHaveLength(9)
    })

    it('over several saved forests: points to them, and they can still be browsed', async () => {
      const saved = [1, 2, 3].map(id => ({ ...forest, max_hops: 3, id }))
      await render(refused(reroll(saved), 'no-new-forests', [3], []))
      expect(text(alert())).toBe('We can’t make new forests right now. You can still look through the saved ones.')
      const next = $<HTMLButtonElement>('[data-testid="forest-saved-next"]')!
      expect(next.getAttribute('aria-disabled')).toBe('false')
      next.click()
      expect(events).toEqual([{ type: 'browse', step: 1 }])
    })

    it('over a shown forest with another step count stored: offers that one', async () => {
      await render(refused(reroll(), 'no-new-forests', [3, 5]))
      expect(text(showStored())).toBe('Show the 5-step forest')
      expect(links()).toEqual([])
    })

    // Rule: while the message shows, the primary is inert, still focusable, and says why.
    it('holds the primary still and ties it to the message', async () => {
      for (const s of [refused(loading(), 'not-stored', []), refused(reroll(), 'no-new-forests', [3])]) {
        await render(s)
        expect(primary().getAttribute('aria-disabled')).toBe('true')
        expect(primary().hasAttribute('disabled')).toBe(false)
        expect(primary().getAttribute('aria-describedby')).toBe('forest-alert-text')
        expect(message()).not.toBe('')
        primary().click()
      }
      expect(events).toEqual([])
      // Every other failure leaves it live and undescribed.
      await render(failed(loading(), 'timeout'))
      expect(primary().getAttribute('aria-disabled')).toBe('false')
      expect(primary().hasAttribute('aria-describedby')).toBe(false)
    })

    // Floor 3: focus is never dropped when the control that had it goes.
    it('moves focus from Cancel, and from the offer once pressed, to the primary', async () => {
      await render(asked(5))
      $<HTMLButtonElement>('[data-testid="forest-cancel"]')!.focus()
      const s = refused(asked(5), 'not-stored', [3])
      await render(s)
      expect(el.shadowRoot!.activeElement).toBe(primary())
      showStored()!.focus()
      await render(reduceForestApp(s, { type: 'show-stored', maxHops: 3 }))
      expect(showStored()).toBeNull()
      expect(el.shadowRoot!.activeElement).toBe(primary())
    })

    it('moves focus from a followed link to the heading of the new word', async () => {
      const s = refused(loading(), 'not-stored', [])
      await render(s)
      links()[0].focus()
      await render(reduceForestApp(s, { type: 'word-committed', word: 'anchor' }))
      expect(el.shadowRoot!.activeElement).toBe($('h2'))
    })

    // The suggestions must be seen on a phone: they sit with the message, never in the part a closed sheet hides.
    it('keeps the links out of everything a closed or minimised phone sheet hides', async () => {
      await render(refused(loading(), 'not-stored', []))
      expect(el.hasAttribute('sheet-open')).toBe(false)
      expect(links()).toHaveLength(4)
      for (const a of links()) expect(a.closest('.body, .controls, .saved, .on-graph, .sheet-toggle')).toBeNull()
    })
  })

  // Floor 2: every interactive element is a semantic control with a name.
  it('uses only named buttons, links, selects and inputs as controls', async () => {
    const refused = reduceForestApp(loading(), {
      type: 'failed', seq: loading().seq, error: 'not-stored', retryAfterSeconds: null,
      alternatives: { storedHops: [], suggestions: [{ word: 'anchor', forestId: 8 }] },
    })
    for (const s of [start(), loading(), shown(), refused]) {
      await render(s)
      for (const c of $$('button, select, input, a')) {
        const name = c.getAttribute('aria-label') ?? (c.id ? text($(`label[for="${c.id}"]`)) : '') ?? ''
        expect((name || text(c)).length, c.outerHTML).toBeGreaterThan(0)
      }
      expect($$('[role="button"], [onclick]')).toHaveLength(0)
    }
  })

  // Rule: each route to an endpoint is its own item, lit and selected on its own.
  describe('two routes to one endpoint', () => {
    const second = { ...forest.endpoints[0], path: [forest.source, 'another way', forest.endpoints[0].id], line: 'Another route.' }
    const routes: ForestResponse = { ...forest, endpoints: [forest.endpoints[0], second] }
    const twoRoutes = () => { const s = loading(); return reduceForest(s, { type: 'settled', seq: s.seq, response: routes }) }

    it('lights and selects only the chosen route', async () => {
      await render(twoRoutes(), new Set([pathKey(second)]))
      expect(items().length).toBe(2)
      expect(items().map(i => i.hasAttribute('data-lit'))).toEqual([false, true])
      items()[1].querySelector<HTMLButtonElement>('[data-testid="forest-highlight"]')!.click()
      expect(events).toEqual([{ type: 'select', target: pathTarget(second) }])
      await render(run(twoRoutes(), { type: 'select', target: pathTarget(second) }))
      const pressed = items().map(i => i.querySelector('[data-testid="forest-highlight"]')!.getAttribute('aria-pressed'))
      expect(pressed).toEqual(['false', 'true'])
    })
  })

  describe('saved forests', () => {
    const copy = (f: ForestResponse): ForestResponse => JSON.parse(JSON.stringify(f))
    const other: ForestResponse = { ...forest, endpoints: forest.endpoints.slice(0, 2) }
    const withSaved = (s = shown(), forests = [copy(other), copy(forest), copy(other)]) =>
      reduceForest(s, { type: 'saved-loaded', word: s.word, maxHops: s.maxHops, forests })
    const browser = () => $('[data-testid="forest-saved"]')
    const prev = () => $<HTMLButtonElement>('[data-testid="forest-saved-prev"]')!
    const next = () => $<HTMLButtonElement>('[data-testid="forest-saved-next"]')!

    it('shows the position and named Previous and Next buttons once a list is loaded', async () => {
      await render(shown())
      expect(browser()).toBeNull()
      await render(withSaved())
      expect(text($('[data-testid="forest-saved-position"]'))).toBe('Saved forest 2 of 3')
      expect(prev().getAttribute('aria-label')).toBe('Previous saved forest')
      expect(next().getAttribute('aria-label')).toBe('Next saved forest')
    })

    it('emits one browse event per press', async () => {
      await render(withSaved())
      next().click()
      prev().click()
      expect(events).toEqual([{ type: 'browse', step: 1 }, { type: 'browse', step: -1 }])
    })

    // Floor 12: the buttons are inert while a forest is forging.
    it('disables browsing in flight, and the handler ignores presses', async () => {
      await render(run(withSaved(), { type: 'forge' }))
      expect(next().getAttribute('aria-disabled')).toBe('true')
      next().click()
      expect(events).toEqual([])
    })

    it('hides the browser when only the shown forest is saved', async () => {
      await render(withSaved(shown(), [copy(forest)]))
      expect(browser()).toBeNull()
    })

    it('without a position, says how many are saved', async () => {
      await render(withSaved(shown(), [copy(other), copy(other)]))
      expect(text($('[data-testid="forest-saved-position"]'))).toBe('2 saved forests')
    })

    it('announces the forest a press brings in, and leaves a closed sheet closed', async () => {
      await render(withSaved())
      el.sheetOpen = false
      await el.updateComplete
      await render(run(withSaved(), { type: 'browse', step: 1 }))
      expect(text($('[role="status"]'))).toBe('Saved forest 3 of 3: 2 metaphors, 2 live.')
      expect(el.hasAttribute('sheet-open')).toBe(false)
    })
  })

  describe('phone sheet', () => {
    it('renders the sheet toggle only while there is a list', async () => {
      expect($('[data-testid="forest-sheet-toggle"]')).toBeNull()
      await render(shown())
      expect($('[data-testid="forest-sheet-toggle"]')).not.toBeNull()
    })

    it('Escape from the head controls collapses the open sheet when nothing is selected', async () => {
      await render(loading())
      await render(shown())
      expect(el.hasAttribute('sheet-open')).toBe(true)
      primary().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }))
      await el.updateComplete
      expect(el.hasAttribute('sheet-open')).toBe(false)
      expect(events).toEqual([])
    })

    it('opens the sheet when a new forest arrives, and the toggle collapses it', async () => {
      await render(loading())
      await render(shown())
      const toggle = $<HTMLButtonElement>('[data-testid="forest-sheet-toggle"]')!
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(el.hasAttribute('sheet-open')).toBe(true)
      toggle.click()
      await el.updateComplete
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(text(toggle)).toBe('Show 9 metaphors')
    })
  })

  describe('phone sheet: minimise', () => {
    const device = () => (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM
    beforeEach(() => device().setViewport({ width: 390, height: 844 }))
    afterEach(() => device().setViewport({ width: 1024, height: 768 }))

    const handle = () => $<HTMLButtonElement>('[data-testid="forest-sheet-handle"]')!
    const toggle = () => $<HTMLButtonElement>('[data-testid="forest-sheet-toggle"]')!
    const minimised = () => el.hasAttribute('sheet-minimised')
    const visible = (sel: string) => { const node = $(sel); return !!node && getComputedStyle(node).display !== 'none' }
    const press = async (b: HTMLButtonElement) => { b.click(); await el.updateComplete }
    const escape = async (from: Element) => {
      from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }))
      await el.updateComplete
    }
    const withList = async () => { await render(loading()); await render(shown()) }

    // Rule: the handle is a real button whose name and expanded state say what a press will do.
    it('the handle minimises and restores, and says which it will do', async () => {
      expect(handle().tagName).toBe('BUTTON')
      expect(handle().getAttribute('aria-label')).toBe('Minimise forest panel')
      expect(handle().getAttribute('aria-expanded')).toBe('true')
      expect(minimised()).toBe(false)
      await press(handle())
      expect(minimised()).toBe(true)
      expect(handle().getAttribute('aria-label')).toBe('Show forest panel')
      expect(handle().getAttribute('aria-expanded')).toBe('false')
      await press(handle())
      expect(minimised()).toBe(false)
      expect(el.hasAttribute('sheet-open')).toBe(false)
    })

    // Rule: tapping the handle again restores the height the sheet had before it was minimised.
    it('restores an open sheet to Open, and a bar to Bar', async () => {
      await withList()
      expect(el.hasAttribute('sheet-open')).toBe(true)
      await press(handle())
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([true, false])
      await press(handle())
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([false, true])
      await press(toggle())
      await press(handle())
      await press(handle())
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([false, false])
    })

    // Rule: Minimised keeps the heading, status, error and handle, and takes everything else out of view and the tab order.
    // (Each test reads styles once: happy-dom keeps a shadow element's first computed style through later changes.)
    const kept = ['h2', '[role="status"]', '[data-testid="forest-sheet-handle"]']
    const hidden = ['.controls', '[data-testid="forest-saved"]', '.on-graph', '[data-testid="forest-sheet-toggle"]', '[data-testid="forest-body"]']
    const withSavedList = () => reduceForest(shown(), { type: 'saved-loaded', word: 'patience', maxHops: shown().maxHops, forests: [{ ...forest }, { ...forest }] })

    it('open, shows the heading, status, controls, saved forests, checkbox, list button and list', async () => {
      await render(loading())
      await render(withSavedList())
      expect(el.hasAttribute('sheet-open')).toBe(true)
      expect(text($('[role="status"]'))).not.toBe('')
      for (const sel of [...kept, ...hidden]) expect(visible(sel), `${sel} open`).toBe(true)
    })

    it('minimised from Open, shows only the heading, status and handle', async () => {
      await render(loading())
      await render(withSavedList())
      await press(handle())
      expect(text($('[role="status"]'))).not.toBe('')
      for (const sel of kept) expect(visible(sel), `${sel} minimised`).toBe(true)
      for (const sel of hidden) expect(visible(sel), `${sel} minimised`).toBe(false)
    })

    it('minimised, still shows an error', async () => {
      await render(failed(run(shown(), { type: 'forge' }), 'timeout'))
      await press(handle())
      expect(minimised()).toBe(true)
      // Text only: happy-dom matches :empty on any element without child elements, so it reports every alert hidden.
      expect(text($('[role="alert"]'))).toContain('took too long')
    })

    it('hides the handle on a desktop', async () => {
      device().setViewport({ width: 1024, height: 768 })
      expect($('[data-testid="forest-sheet-handle"]')).not.toBeNull()
      expect(visible('[data-testid="forest-sheet-handle"]')).toBe(false)
    })

    // Rule: Escape only ever closes the list; with no list open it does nothing.
    it('Escape does nothing while minimised or in Bar', async () => {
      await withList()
      await press(handle())
      await escape($('h2')!)
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([true, false])
      await press(handle())
      await escape(primary())
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([false, false]) // closed the list
      await escape(primary())
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([false, false]) // a second Escape: still Bar
      expect(events).toEqual([])
    })

    // Rule: only a forest you forged opens the list, and never from Minimised; the status still says what came.
    it('a forest forged while minimised leaves it minimised, and the handle restores the height it had', async () => {
      await render(loading())
      await press(handle())
      await render(shown())
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([true, false])
      expect(text($('[role="status"]'))).toContain('Found 9 metaphors')
      await press(handle())
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([false, false])
      // baseline: the same forest forged in Bar opens the list
      await render(loading())
      await render(shown())
      expect(el.hasAttribute('sheet-open')).toBe(true)
    })

    it('a forest that arrives without a press leaves the height as it is', async () => {
      const opened = reduceForestApp(start(), { type: 'opened', response: forest })
      expect(opened.content.kind).toBe('forest')
      await render(opened)
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([false, false])
      await press(handle())
      const saved = reduceForest(opened, { type: 'saved-loaded', word: 'patience', maxHops: opened.maxHops, forests: [{ ...forest }, { ...forest }] })
      await render(saved)
      await render(run(saved, { type: 'browse', step: 1 }))
      expect(text($('[role="status"]'))).toContain('Saved forest')
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([true, false])
    })

    it('a panel that first renders with a forest already there starts in Bar', async () => {
      const fresh = new MfForestPanel()
      fresh.state = shown()
      document.body.appendChild(fresh)
      await fresh.updateComplete
      expect(fresh.shadowRoot!.querySelectorAll('[data-testid="forest-item"]')).toHaveLength(9)
      expect([fresh.hasAttribute('sheet-minimised'), fresh.hasAttribute('sheet-open')]).toEqual([false, false])
      fresh.remove()
    })

    // Rule: Open needs a list; when the word changes, an open sheet drops to Bar and a minimised one stays put.
    it('a new word drops Open to Bar, and leaves Minimised minimised with Bar to come back to', async () => {
      const newWord = run(shown(), { type: 'word-committed', word: 'fire' })
      await withList()
      await render(newWord)
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([false, false])
      await withList()
      await press(handle())
      await render(newWord)
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([true, false])
      await press(handle())
      expect([minimised(), el.hasAttribute('sheet-open')]).toEqual([false, false])
    })

    // Rule: a control that minimising hides never keeps focus; it goes to the handle.
    it('moves focus from a control it hides to the handle', async () => {
      await withList()
      $<HTMLHeadingElement>('h2')!.focus()
      await press(handle())
      expect(el.shadowRoot!.activeElement).toBe($('h2')) // the heading stays, so focus stays
      await press(handle())
      primary().focus()
      await press(handle())
      expect(el.shadowRoot!.activeElement).toBe(handle())
    })
  })

  describe('phone sheet: drag', () => {
    type Device = { setViewport(v: { width: number; height: number }): void; settings: { device: { prefersReducedMotion: string } } }
    const device = () => (window as unknown as { happyDOM: Device }).happyDOM
    let now = 0
    let settles = 0

    beforeEach(() => {
      device().setViewport({ width: 390, height: 844 })
      device().settings.device.prefersReducedMotion = 'reduce'
      now = 0
      settles = 0
      vi.spyOn(performance, 'now').mockImplementation(() => now)
      el.addEventListener('mf-forest-sheet-settle', () => { settles++ })
      // The heights a phone lays each state out at.
      el.getBoundingClientRect = () => ({ height: el.hasAttribute('sheet-minimised') ? 56 : el.hasAttribute('sheet-open') ? 600 : 200 }) as DOMRect
    })

    afterEach(() => {
      device().setViewport({ width: 1024, height: 768 })
      device().settings.device.prefersReducedMotion = 'no-preference'
      vi.restoreAllMocks()
    })

    const pointer = (target: Element, type: string, y: number, at: number) => {
      now = at
      target.dispatchEvent(new PointerEvent(type, { clientY: y, pointerId: 1, isPrimary: true, button: 0, bubbles: true, composed: true }))
    }
    const titleRow = () => $('.title-row')!
    const handle = () => $<HTMLButtonElement>('[data-testid="forest-sheet-handle"]')!
    const toggle = () => $<HTMLButtonElement>('[data-testid="forest-sheet-toggle"]')!
    const press = async (b: HTMLButtonElement) => { b.click(); await el.updateComplete }
    const tick = () => new Promise(r => setTimeout(r, 0))
    const sheet = () => el.hasAttribute('sheet-minimised') ? 'min' : el.hasAttribute('sheet-open') ? 'open' : 'bar'
    const dragging = () => el.hasAttribute('dragging')

    // Rule: a slow drag follows the finger between Minimised and the tallest height, then rests on the nearest height, once.
    it('a slow drag follows the finger within the heights and settles on the nearest', async () => {
      await render(loading())
      await render(shown())
      await press(toggle())
      expect(sheet()).toBe('bar')
      pointer(titleRow(), 'pointerdown', 700, 0)
      pointer(titleRow(), 'pointermove', 697, 10)
      expect(dragging()).toBe(false) // under the slop, still a tap
      pointer(titleRow(), 'pointermove', 690, 20)
      expect(dragging()).toBe(true)
      expect(el.style.height).toBe('210px')
      pointer(titleRow(), 'pointermove', 0, 300)
      expect(el.style.height).toBe('600px')
      pointer(titleRow(), 'pointermove', 900, 600)
      expect(el.style.height).toBe('56px')
      pointer(titleRow(), 'pointermove', 350, 900)
      expect(el.style.height).toBe('550px')
      expect(settles).toBe(0)
      pointer(titleRow(), 'pointerup', 350, 1200)
      await tick()
      expect([sheet(), dragging(), el.style.height, settles]).toEqual(['open', false, '', 1])
    })

    // Rule: a quick flick moves one height in its direction; the same move made slowly does not.
    it('a flick moves one height in its direction', async () => {
      await render(loading())
      await render(shown())
      await press(toggle())
      pointer(titleRow(), 'pointerdown', 700, 0)
      pointer(titleRow(), 'pointermove', 690, 10)
      pointer(titleRow(), 'pointerup', 680, 20)
      await tick()
      expect(sheet()).toBe('open')
      await press(toggle())
      pointer(titleRow(), 'pointerdown', 300, 1000)
      pointer(titleRow(), 'pointermove', 310, 1010)
      pointer(titleRow(), 'pointerup', 320, 1020)
      await tick()
      expect(sheet()).toBe('min')
      await press(handle())
      expect(sheet()).toBe('bar')
      pointer(titleRow(), 'pointerdown', 700, 2000)
      pointer(titleRow(), 'pointermove', 680, 2200)
      pointer(titleRow(), 'pointerup', 680, 2400)
      await tick()
      expect(sheet()).toBe('bar')
    })

    // Rule: without a list there is no Open: a drag up stops at Bar.
    it('without a list, a drag up stops at Bar', async () => {
      await render(start())
      pointer(titleRow(), 'pointerdown', 700, 0)
      pointer(titleRow(), 'pointermove', 100, 300)
      expect(el.style.height).toBe('200px')
      pointer(titleRow(), 'pointerup', 100, 600)
      await tick()
      expect(sheet()).toBe('bar')
    })

    it('a list that goes during a drag leaves no Open to land on', async () => {
      await render(loading())
      await render(shown())
      await press(toggle())
      pointer(titleRow(), 'pointerdown', 700, 0)
      pointer(titleRow(), 'pointermove', 200, 300)
      expect(el.style.height).toBe('600px')
      await render(run(shown(), { type: 'word-committed', word: 'fire' }))
      pointer(titleRow(), 'pointerup', 200, 600)
      await tick()
      expect(sheet()).toBe('bar')
    })

    // Rule: dragged to Minimised, the handle brings back the height the drag started from.
    it('a drag down to Minimised remembers where it came from', async () => {
      await render(loading())
      await render(shown())
      pointer(titleRow(), 'pointerdown', 300, 0)
      pointer(titleRow(), 'pointermove', 800, 300)
      pointer(titleRow(), 'pointerup', 800, 600)
      await tick()
      expect(sheet()).toBe('min')
      await press(handle())
      expect(sheet()).toBe('open')
    })

    // Rule: a tap on the handle is a press; a drag that starts on it is not also a press.
    it('a tap on the handle presses it, and a drag from it does not', async () => {
      await render(start())
      pointer(handle(), 'pointerdown', 20, 0)
      pointer(handle(), 'pointermove', 23, 10)
      pointer(handle(), 'pointerup', 23, 20)
      expect([dragging(), settles]).toEqual([false, 0])
      await press(handle()) // the click the tap makes
      expect(sheet()).toBe('min')
      pointer(handle(), 'pointerdown', 800, 100)
      pointer(handle(), 'pointermove', 700, 400)
      expect(dragging()).toBe(true)
      pointer(handle(), 'pointerup', 700, 700)
      handle().click() // the click a mouse drag ends with
      await tick()
      expect(sheet()).toBe('bar')
      await press(handle())
      expect(sheet()).toBe('min') // the next press works
    })

    // Rule: a press that stays a tap never captures the pointer, so the browser
    // clicks the button that was pressed; only a drag captures it.
    it('captures the pointer for a drag, never for a tap', async () => {
      const capture = vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockImplementation(() => {})
      await render(start())
      pointer(handle(), 'pointerdown', 20, 0)
      pointer(handle(), 'pointermove', 23, 10)
      pointer(handle(), 'pointerup', 23, 20)
      expect(capture).not.toHaveBeenCalled()
      pointer(handle(), 'pointerdown', 20, 100)
      pointer(handle(), 'pointermove', 60, 110)
      expect(capture).toHaveBeenCalledTimes(1)
      pointer(handle(), 'pointerup', 60, 400)
    })

    it('a cancelled drag puts the sheet back where it was', async () => {
      await render(start())
      pointer(titleRow(), 'pointerdown', 700, 0)
      pointer(titleRow(), 'pointermove', 600, 50)
      expect(dragging()).toBe(true)
      pointer(titleRow(), 'pointercancel', 600, 60)
      await tick()
      expect([sheet(), dragging(), el.style.height, settles]).toEqual(['bar', false, '', 1])
    })

    // Rule: with motion allowed, a released sheet slides to its height and only then settles; a press meanwhile is ignored.
    it('with motion allowed, slides to the height before it settles', async () => {
      device().settings.device.prefersReducedMotion = 'no-preference'
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      try {
        await render(loading())
        await render(shown())
        await press(toggle())
        pointer(titleRow(), 'pointerdown', 700, 0)
        pointer(titleRow(), 'pointermove', 600, 300)
        pointer(titleRow(), 'pointerup', 600, 600)
        expect([dragging(), el.style.height, settles]).toEqual([true, '200px', 0])
        pointer(titleRow(), 'pointerdown', 600, 610)
        pointer(titleRow(), 'pointermove', 300, 620)
        expect(el.style.height).toBe('200px')
        pointer(titleRow(), 'pointerup', 300, 630)
        await vi.advanceTimersByTimeAsync(1000)
        expect([sheet(), dragging(), el.style.height, settles]).toEqual(['bar', false, '', 1])
      } finally {
        vi.useRealTimers()
      }
    })

    // Rule: only the handle and title row drag, and only on a phone.
    it('the list button does not drag, and nothing drags on a desktop', async () => {
      await render(loading())
      await render(shown())
      pointer(toggle(), 'pointerdown', 700, 0)
      pointer(toggle(), 'pointermove', 500, 10)
      expect(dragging()).toBe(false)
      pointer(toggle(), 'pointerup', 500, 20)
      device().setViewport({ width: 1024, height: 768 })
      pointer(titleRow(), 'pointerdown', 700, 100)
      pointer(titleRow(), 'pointermove', 500, 110)
      expect(dragging()).toBe(false)
      pointer(titleRow(), 'pointerup', 500, 120)
      device().setViewport({ width: 390, height: 844 })
      pointer(titleRow(), 'pointerdown', 700, 200)
      pointer(titleRow(), 'pointermove', 500, 210)
      expect(dragging()).toBe(true) // baseline: the same drag on a phone
    })
  })

  describe('streaming', () => {
    type StreamEvent = Extract<ForestEvent, { type: 'stream' }>['event']
    const stream = (s: ForestState, ...evs: StreamEvent[]) =>
      evs.reduce((acc, event) => reduceForest(acc, { type: 'stream', seq: acc.seq, event }), s)
    const hop = (pathId: string, from: string, to: string): StreamEvent => ({ type: 'hop', pathId, facet: 0, from, to, ground: 'g' })
    const snapshot = (n: number): StreamEvent => ({ type: 'forest', forest: { ...forest, endpoints: forest.endpoints.slice(0, n) } })
    const status = () => text($('[role="status"]'))

    // Rule: while streaming, the status counts the metaphors of the latest snapshot.
    it('says how many metaphors are forged so far, from the latest snapshot', async () => {
      const first = stream(loading(), hop('f0', 'patience', 'dormant seed'))
      expect(first.request.kind).toBe('streaming')
      await render(first)
      expect(status()).toBe('Forging… no metaphors so far')
      await render(stream(first, snapshot(1)))
      expect(status()).toBe('Forging… 1 metaphor so far')
      const four = stream(first, snapshot(1), snapshot(4), hop('f1', 'patience', 'peat bog'))
      await render(four)
      expect(status()).toBe('Forging… 4 metaphors so far')
      // a re-roll counts only its own snapshots, not the forest still shown
      const reroll = stream(run(shown(), { type: 'forge' }), hop('f0', 'patience', 'dormant seed'))
      await render(reroll)
      expect(items()).toHaveLength(9)
      expect(status()).toBe('Forging… no metaphors so far')
    })

    // Rule: the list only ever shows judged metaphors, from the latest snapshot.
    it('lists the latest snapshot and nothing a hop or verdict adds', async () => {
      const s = stream(loading(), hop('f0', 'patience', 'dormant seed'), snapshot(2), hop('f0b0', 'dormant seed', 'seed vault'), { type: 'kept', pathId: 'f0b0', endpoint: 'seed vault', score: 7 })
      await render(s)
      expect(items().map(i => text(i.querySelector('h3')))).toEqual(forest.endpoints.slice(0, 2).map(e => e.id))
    })

    it('keeps the in-flight controls while streaming', async () => {
      await render(stream(loading(), snapshot(2)))
      expect(text(primary())).toBe('Forging…')
      expect(primary().getAttribute('aria-disabled')).toBe('true')
      expect($('[data-testid="forest-cancel"]')).not.toBeNull()
      expect($('#forest-on-graph')).not.toBeNull()
      primary().click()
      expect(events).toEqual([])
    })

    it('Cancel while streaming returns focus to the primary and says the forest is kept', async () => {
      const s = stream(loading(), snapshot(2))
      await render(s)
      const cancel = $<HTMLButtonElement>('[data-testid="forest-cancel"]')!
      cancel.focus()
      cancel.click()
      await render(reduceForest(s, { type: 'cancel' }))
      expect(el.shadowRoot!.activeElement).toBe(primary())
      expect(status()).toBe('Forging stopped. Your last forest is still shown.')
      expect(items()).toHaveLength(2)
    })

    it('a stream error keeps the list and says the last forest is still shown', async () => {
      await render(stream(loading(), snapshot(2), { type: 'error', kind: 'timeout' }))
      expect(text($('[role="alert"]'))).toContain('Your last forest is still shown.')
      expect(items()).toHaveLength(2)
    })

    // Rule: the sheet opens once for a stream; later snapshots never reopen a sheet the user closed.
    it('opens the phone sheet on the first snapshot only', async () => {
      const first = stream(loading(), snapshot(1))
      await render(loading())
      await render(first)
      expect(el.hasAttribute('sheet-open')).toBe(true)
      $<HTMLButtonElement>('[data-testid="forest-sheet-toggle"]')!.click()
      await el.updateComplete
      expect(el.hasAttribute('sheet-open')).toBe(false)
      const later = stream(first, snapshot(3))
      await render(later)
      await render(stream(later, { type: 'done', forest }))
      expect(el.hasAttribute('sheet-open')).toBe(false)
    })
  })
})
