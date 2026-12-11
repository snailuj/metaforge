import { test, expect } from '@playwright/test'

// Canvas-Draws-The-Frame in a real browser: drawing the same frame twice gives
// the same pixels, for each glow method and at two pixel ratios. A nudged copy
// of the frame must change the pixels, so the comparison cannot pass on a
// blank or frozen canvas. Set CANVAS_SHOT to a file path to keep a screenshot.

test('the same frame drawn twice gives the same pixels, and a nudged frame does not', async ({ page }) => {
  const errors: string[] = []
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.on('pageerror', err => errors.push(String(err)))
  await page.goto('/e2e/fixture-canvas.html')
  await page.waitForFunction(() => (window as unknown as { mfReady?: boolean }).mfReady === true)

  for (const glow of ['full', 'sprite', 'off']) {
    for (const pixelRatio of [1, 2]) {
      const r = await page.evaluate(([g, pr]) => (window as any).mfCanvas.drawTwice(g, pr), [glow, pixelRatio] as const)
      expect(r.bytes, `${glow} at ${pixelRatio}`).toBe(800 * 600 * 4 * pixelRatio * pixelRatio)
      expect(r.differing, `${glow} at ${pixelRatio}`).toBe(0)
      expect(r.painted, `${glow} at ${pixelRatio}`).toBeGreaterThan(5000 * pixelRatio * pixelRatio)
      expect(r.changed, `${glow} at ${pixelRatio}`).toBeGreaterThan(0)
    }
  }

  const shot = process.env.CANVAS_SHOT
  if (shot) {
    await page.evaluate(() => (window as any).mfCanvas.show('full', 1))
    await page.locator('#host').screenshot({ path: shot })
  }
  expect(errors).toEqual([])
})
