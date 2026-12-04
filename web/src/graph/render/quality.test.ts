import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import { PASS_LIMIT_MS } from '@/perf/verdict'
import { FULL_QUALITY, QUALITY_LADDER, qualityStep, type Quality } from './quality'

const rand = mulberry32(0x9a7e)
/** A window of frame times around `ms`, within 10% either way. */
const window = (ms: number, count = 120) => Array.from({ length: count }, () => ms * (0.9 + 0.2 * rand()))
const SLOW = PASS_LIMIT_MS * 1.5

describe('Quality steps: slow frames step the picture down one rung at a time', () => {
  it('goes full glow, pre-drawn glow, a lower sharpness cap, then no glow, and stays at the bottom', () => {
    let q: Quality = FULL_QUALITY
    const seen: Quality[] = [q]
    for (let i = 0; i < QUALITY_LADDER.length + 2; i++) {
      q = qualityStep(window(SLOW), q)
      seen.push(q)
    }
    expect(seen.map(s => s.rung)).toEqual([0, 1, 2, 3, 3, 3, 3])
    expect(seen.map(s => s.glow)).toEqual(['full', 'sprite', 'sprite', 'off', 'off', 'off', 'off'])
    for (let i = 1; i < seen.length; i++) expect(seen[i].pixelRatioCap).toBeLessThanOrEqual(seen[i - 1].pixelRatioCap)
    expect(seen[0].pixelRatioCap).toBe(Infinity)
    expect(seen[seen.length - 1].pixelRatioCap).toBe(2)
  })
})
