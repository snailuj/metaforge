import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The header bar in a real browser, where its layout can be measured. The API
// is stubbed, so no Go server is needed.

const STRINGS = readFileSync(fileURLToPath(new URL('../../strings/v1/ui.en-GB.ftl', import.meta.url)), 'utf8')
const entry = (w: string) => ({
  word: w,
  senses: [{
    synset_id: '1', pos: 'noun', definition: `the sense of ${w}`,
    synonyms: ['blaze', 'flame', 'ember'].filter(x => x !== w).map(x => ({ word: x, synset_id: '1' })),
    relations: { hypernyms: [], hyponyms: [], similar: [], antonyms: [] },
  }],
})

async function stubApi(page: Page): Promise<void> {
  await page.route('**/strings/v1/ui.ftl', r => r.fulfill({ body: STRINGS, contentType: 'text/plain; charset=utf-8' }))
  await page.route('**/thesaurus/lookup?*', r => r.fulfill({ json: entry(new URL(r.request().url()).searchParams.get('word') ?? '') }))
  await page.route('**/thesaurus/lookups?*', r => {
    const words = new URL(r.request().url()).searchParams.getAll('word')
    return r.fulfill({ json: { results: words.map(entry), missing: [] } })
  })
  await page.route('**/thesaurus/autocomplete?*', r => r.fulfill({ json: [] }))
  await page.route('**/forge/forest/saved?*', r => r.fulfill({ json: { forests: [] } }))
}

type Box = { left: number; top: number; right: number; bottom: number }
const overlap = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** The header and the controls in it, measured once a word's graph is on screen. */
const measure = (page: Page) => page.evaluate(() => {
  const app = document.querySelector('mf-app')!.shadowRoot!
  const header = app.querySelector('mf-nav-header')!
  const box = (el: Element | null) => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  }
  const source = app.querySelector('a.source-link')
  return {
    header: box(header)!,
    controls: {
      home: box(header.shadowRoot!.querySelector('a.home')),
      search: box(app.querySelector('mf-search-bar')),
      link: box(app.querySelector('.link-button')),
      source: source && header.contains(source) ? box(source) : null,
    },
    filters: box(app.querySelector('.rarity-filters'))!,
  }
})

// Rule: at every width from a small phone up, the header holds one 3.5rem row,
// no two of its controls overlap, each is at least 44px square, and the
// filters sit below it.
for (const [width, height] of [[360, 780], [390, 844], [800, 900], [1440, 900]]) {
  test(`the header holds one row at ${width}px, with nothing overlapping`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await stubApi(page)
    await page.goto('/#/word/fire')
    await expect(page.locator('mf-app .link-button')).toHaveCount(1)
    await expect(page.locator('mf-app .rarity-filters')).toHaveCount(1)

    const m = await measure(page)
    expect(m.header.bottom - m.header.top).toBe(56)
    const present = Object.entries(m.controls).filter((e): e is [string, Box] => e[1] !== null)
    expect(present.map(([name]) => name)).toEqual(width > 768 ? ['home', 'search', 'link', 'source'] : ['home', 'search', 'link'])
    for (const [name, b] of present) {
      expect(b.right - b.left, name).toBeGreaterThanOrEqual(44)
      expect(b.bottom - b.top, name).toBeGreaterThanOrEqual(44)
      expect(b.top, name).toBeGreaterThanOrEqual(m.header.top)
      expect(b.bottom, name).toBeLessThanOrEqual(m.header.bottom)
    }
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        expect(overlap(present[i][1], present[j][1]), `${present[i][0]} and ${present[j][0]}`).toBe(false)
      }
    }
    expect(m.filters.top).toBeGreaterThanOrEqual(m.header.bottom)
  })
}
