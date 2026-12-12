import { test, expect } from '@playwright/test'

// Forest-Looks-The-Same in a real browser, on a frame buildFrame built: with a
// route lit, each lit line's grounds are painted as text in their box, no ground
// shows with nothing lit, and a word off the route is painted dimmer than a word
// on it. Set FOREST_SHOT to a file path to keep a screenshot at pixel ratio 1.

test('a lit route paints its grounds, and a word off the route is dimmer than one on it', async ({ page }) => {
  const errors: string[] = []
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.on('pageerror', err => errors.push(String(err)))
  await page.goto('/e2e/fixture-canvas.html')
  await page.waitForFunction(() => (window as unknown as { mfReady?: boolean }).mfReady === true)

  for (const glow of ['full', 'sprite', 'off']) {
    for (const pixelRatio of [1, 2]) {
      const r = await page.evaluate(([g, pr]) => (window as any).mfCanvas.forest(g, pr), [glow, pixelRatio] as const)
      const where = `${glow} at ${pixelRatio}`
      // Both lines of the lit route show their grounds, and no other line does.
      expect(r.grounds.map((g: { rows: string[] }) => g.rows.join(' / ')).sort(), where).toEqual(['slow to catch / then hard to put out', 'spreads past every break'])
      expect(r.unlitLines, where).toBe(0)
      expect(r.plainGrounds, where).toBe(0)
      for (const g of r.grounds) {
        // The bright pixels in the box are the text: with its rows blanked the box is dark.
        expect(g.lit.bright, `${where}: ${g.rows}`).toBeGreaterThan(20 * pixelRatio * pixelRatio)
        expect(g.blank.bright, `${where}: ${g.rows}`).toBeLessThan(g.lit.bright / 10)
      }
      // The frame lit kindle and dimmed ember; the canvas paints ember's label far dimmer.
      expect([r.on.lit, r.off.lit], where).toEqual([true, false])
      expect(r.off.labelOpacity, where).toBeLessThan(r.on.labelOpacity)
      expect(r.on.max, where).toBeGreaterThan(200)
      // The off-path opacity is set by the readable-contrast floor in colours.ts (readableOpacity).
      expect(r.off.max, where).toBeLessThan(r.on.max * 0.6)
    }
  }

  const shot = process.env.FOREST_SHOT
  if (shot) {
    await page.evaluate(() => (window as any).mfCanvas.showForest('full', 1))
    await page.locator('#host').screenshot({ path: shot })
  }
  expect(errors).toEqual([])
})

// The bar sits at the inline start of each ground box, as border-inline-start put it.
test('a ground box keeps its bar on the left of a left-to-right page and the right of a right-to-left one', async ({ page }) => {
  await page.goto('/e2e/fixture-canvas.html')
  await page.waitForFunction(() => (window as unknown as { mfReady?: boolean }).mfReady === true)
  for (const dir of ['ltr', 'rtl'] as const) {
    const sides: Array<{ left: number; right: number }> = await page.evaluate(d => (window as any).mfCanvas.groundBarSides(d), dir)
    expect(sides.length, dir).toBe(2)
    for (const s of sides) {
      const [bar, plain] = dir === 'ltr' ? [s.left, s.right] : [s.right, s.left]
      expect(bar, `${dir}: ${JSON.stringify(s)}`).toBeGreaterThan(10)
      expect(plain, `${dir}: ${JSON.stringify(s)}`).toBeLessThan(bar / 4)
    }
  }
})
