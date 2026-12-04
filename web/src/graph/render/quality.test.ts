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
    expect([q.rung, q.glow, q.pixelRatioCap]).toEqual([0, 'full', Infinity])
    for (let i = 1; i < path.length; i++) expect(path[i - 1] - path[i]).toBeGreaterThanOrEqual(0)
    for (let i = 1; i < path.length; i++) expect(path[i - 1] - path[i]).toBeLessThanOrEqual(1)
  })
})

describe('Quality steps: a phone settles on the best rung it can hold instead of flapping', () => {
  /** The rung at each window for a phone whose frames at rung r take about costs[r] ms. */
  function simulate(costs: readonly number[], windows: number, r: () => number): number[] {
    let q: Quality = FULL_QUALITY
    const rungs: number[] = []
    for (let w = 0; w < windows; w++) {
      rungs.push(q.rung)
      const c = costs[q.rung]
      q = qualityStep(Array.from({ length: MIN_SAMPLES }, () => c * (0.9 + 0.2 * r())), q)
    }
    return rungs
  }

  /** Costs that fall rung by rung, each step by a random share. */
  function randomCosts(r: () => number): number[] {
    const bottom = 1 + r() * 20
    const sprite2 = bottom * (1 + r())
    const sprite = sprite2 * (1 + 0.6 * r())
    return [sprite * (1 + 3 * r()), sprite, sprite2, bottom]
  }

  /** A phone with room to spare on one rung and too slow on the rung above it. */
  function flapProneCosts(r: () => number): number[] {
    const best = 1 + Math.floor(r() * (QUALITY_LADDER.length - 1))
    const costs = new Array<number>(QUALITY_LADDER.length)
    costs[best] = 1.5 + r() * 5.5
    costs[best - 1] = 20 + r() * 25
    for (let i = best - 2; i >= 0; i--) costs[i] = costs[i + 1] * (1 + 0.5 * r())
    for (let i = best + 1; i < costs.length; i++) costs[i] = costs[i - 1] * (0.6 + 0.4 * r())
    return costs
  }

  it('changes rung rarely and spends little time on a rung too slow to hold, over many phones', () => {
    const r = mulberry32(0xf1a9)
    const last = QUALITY_LADDER.length - 1
    // Window times run 0.9 to 1.1 of the cost, so these bounds decide each rung outright.
    const passes = (c: number) => c * 1.1 <= PASS_LIMIT_MS
    const straddles = (c: number, limit: number) => c * 0.9 <= limit && c * 1.1 > limit
    let trials = 0
    let flapProne = 0
    while (trials < 300) {
      const costs = trials % 2 ? flapProneCosts(r) : randomCosts(r)
      if (costs.some(c => straddles(c, PASS_LIMIT_MS) || straddles(c, HEADROOM_MS))) continue
      trials++
      const best = costs.findIndex(passes)
      const target = best < 0 ? last : best
      // The rung above the best one fails while the best has room: the case that flaps.
      if (best > 0 && costs[best] * 1.1 <= HEADROOM_MS) flapProne++

      // Judged on the second half, once the phone has had time to settle.
      const late = simulate(costs, 400, r).slice(200)
      const changes = late.filter((v, i) => i > 0 && v !== late[i - 1]).length
      const tooSlow = late.filter(v => v !== last && !passes(costs[v])).length
      expect(changes, `costs ${costs.map(c => c.toFixed(1))}`).toBeLessThanOrEqual(20)
      expect(tooSlow, `costs ${costs.map(c => c.toFixed(1))}`).toBeLessThanOrEqual(10)
      expect(late.filter(v => v === target).length).toBeGreaterThanOrEqual(180)
    }
    expect(flapProne).toBeGreaterThan(140)
  })
})
