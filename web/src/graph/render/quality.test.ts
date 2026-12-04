import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import { PASS_LIMIT_MS } from '@/perf/verdict'
import { FULL_QUALITY, HEADROOM_MS, MIN_SAMPLES, QUALITY_LADDER, qualityStep, type Quality } from './quality'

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

describe('Quality steps: between the headroom line and the pass mark, or on too few frames, the rung holds', () => {
  const rungs = (from: Quality) => {
    const all: Quality[] = [from]
    for (let i = 1; i < QUALITY_LADDER.length; i++) all.push(qualityStep(window(SLOW), all[i - 1]))
    return all
  }

  it('holds every rung through windows in the band between the two limits', () => {
    expect(HEADROOM_MS).toBeLessThan(PASS_LIMIT_MS / 1.5)
    const middle = (HEADROOM_MS + PASS_LIMIT_MS) / 2
    for (const start of rungs(FULL_QUALITY)) {
      let q = start
      for (let i = 0; i < 50; i++) {
        const samples = window(middle)
        q = qualityStep(samples, q)
        expect(q.rung).toBe(start.rung)
      }
    }
  })

  it('holds every rung on a window too short to judge, however slow or fast', () => {
    expect(MIN_SAMPLES).toBeGreaterThan(1)
    for (const start of rungs(FULL_QUALITY)) {
      for (const ms of [SLOW, 2, PASS_LIMIT_MS * 3]) {
        expect(qualityStep(window(ms, MIN_SAMPLES - 1), start).rung).toBe(start.rung)
        expect(qualityStep([], start).rung).toBe(start.rung)
      }
    }
  })
})

describe('Quality steps: frames with room to spare step the picture back up, one rung at a time', () => {
  it('climbs from the bottom to full glow once a slow spell ends', () => {
    let q: Quality = FULL_QUALITY
    for (let i = 0; i < 6; i++) q = qualityStep(window(SLOW), q)
    expect(q.rung).toBe(QUALITY_LADDER.length - 1)
    const path = [q.rung]
    for (let i = 0; i < 4 * QUALITY_LADDER.length && q.rung > 0; i++) {
      q = qualityStep(window(HEADROOM_MS * 0.6), q)
      path.push(q.rung)
    }
    expect(q).toMatchObject(FULL_QUALITY)
    for (let i = 1; i < path.length; i++) expect(path[i - 1] - path[i]).toBeGreaterThanOrEqual(0)
    for (let i = 1; i < path.length; i++) expect(path[i - 1] - path[i]).toBeLessThanOrEqual(1)
  })
})
