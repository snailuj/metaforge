import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The browse graph in the real app, on the real physics module: the page loads,
// the canvas paints, and clicking a word sends mf-node-select for that word.
// The page makes no request to the grading sidecar. The API is stubbed, so no
// Go server is needed; the physics module must be built first (npm run build:wasm).

const STRINGS = readFileSync(fileURLToPath(new URL('../../strings/v1/ui.en-GB.ftl', import.meta.url)), 'utf8')

const word = (w: string) => ({ word: w, synset_id: '1' })
const PATIENCE = {
  word: 'patience',
  senses: [{
    synset_id: '1',
    pos: 'noun',
    definition: 'calm endurance of trouble or delay',
    synonyms: [word('forbearance'), word('tolerance'), word('endurance')],
    relations: { hypernyms: [word('good nature')], hyponyms: [], similar: [word('calm'), word('composure')], antonyms: [word('impatience')] },
  }],
}

async function stubApi(page: Page): Promise<void> {
  await page.route('**/strings/v1/ui.ftl', r => r.fulfill({ body: STRINGS, contentType: 'text/plain; charset=utf-8' }))
  await page.route('**/thesaurus/lookup?*', r => {
    const w = new URL(r.request().url()).searchParams.get('word') ?? ''
    return r.fulfill({ json: w === 'patience' ? PATIENCE : { word: w, senses: [] } })
  })
  await page.route('**/thesaurus/autocomplete?*', r => r.fulfill({ json: [] }))
  await page.route('**/forge/forest/saved?*', r => r.fulfill({ json: { forests: [] } }))
}

test('the graph paints and a clicked word sends mf-node-select', async ({ page }) => {
  const errors: string[] = []
  const grading: string[] = []
  page.on('pageerror', err => errors.push(String(err)))
  page.on('request', req => { if (req.url().includes('/api/grading')) grading.push(req.url()) })
  await page.addInitScript(() => {
    const w = window as unknown as { selected: string[] }
    w.selected = []
    window.addEventListener('mf-node-select', e => w.selected.push((e as CustomEvent<{ id: string }>).detail.id))
  })
  await stubApi(page)
  await page.goto('/#/word/patience')

  await expect(page.locator('mf-app mf-force-graph')).toHaveCount(1)

  // The canvas has painted: words and lines leave many pixels that are not clear.
  await page.waitForFunction(() => {
    const el = document.querySelector('mf-app')?.shadowRoot?.querySelector('mf-force-graph')
    const canvas = el?.shadowRoot?.querySelector('canvas')
    if (!canvas || canvas.width === 0) return false
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    let painted = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted++
    return painted > 2000
  }, undefined, { timeout: 15000 })

  // Wait for the words to stop moving, so the click lands where the word is.
  const stillWord = () => page.evaluate(async () => {
    const app = document.querySelector('mf-app')!.shadowRoot!
    const el = app.querySelector('mf-force-graph') as unknown as HTMLElement & { __test_frame?: { nodes: { id: string; x: number; y: number }[] } }
    const where = () => new Map((el.__test_frame?.nodes ?? []).map(n => [n.id, n]))
    const before = where()
    await new Promise(r => setTimeout(r, 300))
    const after = where()
    const rect = el.getBoundingClientRect()
    for (const [id, n] of after) {
      const was = before.get(id)
      if (id === 'patience' || !was || Math.hypot(n.x - was.x, n.y - was.y) > 0.5) continue
      const x = rect.left + n.x
      const y = rect.top + n.y
      // A side panel may cover part of the graph; take a word the pointer can reach.
      if (app.elementFromPoint(x, y) === el) return { id, x, y }
    }
    return null
  })
  let target: { id: string; x: number; y: number } | null = null
  await expect.poll(async () => (target = await stillWord()), { timeout: 15000 }).not.toBeNull()
  const { id: clicked, x, y } = target!
  expect(['forbearance', 'tolerance', 'endurance', 'good nature', 'calm', 'composure', 'impatience']).toContain(clicked)

  const selected = () => page.evaluate(() => (window as unknown as { selected: string[] }).selected)
  expect(await selected()).toStrictEqual([])
  await page.mouse.move(x, y)
  await page.mouse.click(x, y)
  await expect.poll(selected).toStrictEqual([clicked])
  expect(errors).toEqual([])
  expect(grading).toEqual([])
})

// Rule: a drag turns the graph round the central word, so its label stays at its
// screen point while the labels of the words round it move.
test('dragging the canvas leaves the central word\'s label in place and moves another word\'s', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', err => errors.push(String(err)))
  await stubApi(page)
  await page.goto('/#/word/patience')
  await expect(page.locator('mf-app mf-force-graph')).toHaveCount(1)

  type Box = { x: number; y: number }
  /** Every drawn label's top left in the last frame, by word, once two reads 300 ms apart agree. */
  const stillLabels = () => page.evaluate(async () => {
    const el = document.querySelector('mf-app')!.shadowRoot!.querySelector('mf-force-graph') as unknown as {
      __test_frame?: { nodes: { id: string; labelBox: { x: number; y: number } | null }[] }
    }
    const read = () => new Map((el.__test_frame?.nodes ?? []).flatMap(n => (n.labelBox ? [[n.id, { x: n.labelBox.x, y: n.labelBox.y }] as const] : [])))
    const before = read()
    await new Promise(r => setTimeout(r, 300))
    const after = read()
    if (!after.has('patience') || after.size < 3 || after.size !== before.size) return null
    for (const [id, b] of after) {
      const a = before.get(id)
      if (!a || Math.hypot(a.x - b.x, a.y - b.y) > 0.5) return null
    }
    return Object.fromEntries(after)
  })
  let before: Record<string, Box> | null = null
  await expect.poll(async () => (before = await stillLabels()), { timeout: 20000 }).not.toBeNull()

  // A point on the canvas itself, clear of any panel, a quarter of the way in from the left.
  const start = await page.evaluate(() => {
    const app = document.querySelector('mf-app')!.shadowRoot!
    const el = app.querySelector('mf-force-graph')!
    const r = el.getBoundingClientRect()
    for (const fx of [0.25, 0.35, 0.5, 0.65]) {
      const x = r.left + r.width * fx
      const y = r.top + r.height * 0.6
      if (app.elementFromPoint(x, y) === el) return { x, y }
    }
    return null
  })
  expect(start).not.toBeNull()
  await page.mouse.move(start!.x, start!.y)
  await page.mouse.down()
  await page.mouse.move(start!.x + 120, start!.y + 40, { steps: 12 })
  await page.mouse.up()

  let after: Record<string, Box> | null = null
  await expect.poll(async () => (after = await stillLabels()), { timeout: 20000 }).not.toBeNull()
  const centre = [before!.patience, after!.patience]
  expect(Math.abs(centre[1].x - centre[0].x)).toBeLessThan(1.5)
  expect(Math.abs(centre[1].y - centre[0].y)).toBeLessThan(1.5)
  const moved = Object.keys(after!).filter(id => id !== 'patience' && before![id] && Math.hypot(after![id].x - before![id].x, after![id].y - before![id].y) > 10)
  expect(moved.length).toBeGreaterThan(0)
  expect(errors).toEqual([])
})
