import { describe, it, expect, vi } from 'vitest'
import { mulberry32 } from '@/lib/random'
import { PASS_LIMIT_MS } from '@/perf/verdict'
import { FULL_QUALITY, HEADROOM_MS, MAX_PATIENCE, MIN_SAMPLES, PROOF_WINDOWS, QUALITY_LADDER, qualityStep, type Quality } from './quality'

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

  it('judges a window by its finite times alone, and holds when too few are left', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const slow = qualityStep(window(SLOW), FULL_QUALITY)
    const bad = [Number.NaN, Infinity, -Infinity]
    for (const start of [FULL_QUALITY, slow]) {
      for (const ms of [SLOW, HEADROOM_MS * 0.5, (HEADROOM_MS + PASS_LIMIT_MS) / 2]) {
        const clean = window(ms)
        // Junk past the 5% a p95 ignores, so it would move the answer if it were counted.
        const dirty = [...clean]
        for (let i = 0; i < 20; i++) dirty.splice(i * 7, 0, bad[i % 3])
        expect(qualityStep(dirty, start)).toEqual(qualityStep(clean, start))
      }
      const fewFinite = [...window(SLOW, MIN_SAMPLES - 1), ...new Array(40).fill(Infinity)]
      expect(qualityStep(fewFinite, start)).toEqual(start)
    }
    // Junk frame times are a timing bug: logged, not thrown.
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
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

describe('Quality steps: a rung stepped up to must hold for PROOF_WINDOWS windows before the wait starts afresh', () => {
  const fast = () => window(HEADROOM_MS * 0.5)
  const slow = () => window(SLOW)

  it('counts a rung that fails within its proof windows as a failed try, and doubles the wait', () => {
    expect(PROOF_WINDOWS).toBeGreaterThan(2)
    // Down to rung 1, then one calm window tries rung 0.
    let q = qualityStep(slow(), FULL_QUALITY)
    q = qualityStep(fast(), q)
    expect(q.rung).toBe(0)
    const patience = q.patience
    // Rung 0 holds its first two windows, then fails before its proof is done.
    q = qualityStep(fast(), q)
    q = qualityStep(fast(), q)
    q = qualityStep(slow(), q)
    expect(q.rung).toBe(1)
    expect(q.patience).toBe(Math.min(MAX_PATIENCE, patience * 2))
  })

  it('starts the wait afresh once the rung has held its proof windows, so a later slow spell recovers at once', () => {
    // A phone whose rung 0 kept failing on trial, so the wait has grown.
    let q = qualityStep(slow(), FULL_QUALITY)
    for (let tries = 0; tries < 4; tries++) {
      while (q.rung === 1) q = qualityStep(fast(), q)
      q = qualityStep(slow(), q)
    }
    expect(q.rung).toBe(1)
    expect(q.patience).toBeGreaterThanOrEqual(8)
    // The load lightens: rung 0 is tried and holds well past its proof.
    while (q.rung === 1) q = qualityStep(fast(), q)
    for (let i = 0; i < PROOF_WINDOWS; i++) q = qualityStep(fast(), q)
    expect(q.rung).toBe(0)
    expect(q.patience).toBe(1)
    // One slow window steps down; the next calm one steps straight back up.
    q = qualityStep(slow(), q)
    expect(q.rung).toBe(1)
    q = qualityStep(fast(), q)
    expect(q.rung).toBe(0)
  })
})

describe('Quality steps: a phone settles on the best rung it can hold instead of flapping', () => {
  // Window times run 0.9 to 1.1 of the cost, so a window's p95 sits near 1.09 of it.
  const P95_OF_COST = 1.09

  /** The rung at each window, and whether that window was too slow, for a phone whose frames at rung r take about costs[r] ms. */
  function simulate(costs: readonly number[], windows: number, r: () => number): Array<{ rung: number; failed: boolean }> {
    let q: Quality = FULL_QUALITY
    const out: Array<{ rung: number; failed: boolean }> = []
    for (let w = 0; w < windows; w++) {
      const c = costs[q.rung]
      const samples = Array.from({ length: MIN_SAMPLES }, () => c * (0.9 + 0.2 * r()))
      const sorted = [...samples].sort((a, b) => a - b)
      out.push({ rung: q.rung, failed: sorted[Math.ceil(0.95 * sorted.length) - 1] > PASS_LIMIT_MS })
      q = qualityStep(samples, q)
    }
    return out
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

  /** A phone whose frames on one rung put the window's p95 right at `p95` ms, near the pass mark. */
  function nearLineCosts(r: () => number, p95: number): number[] {
    const edge = Math.floor(r() * QUALITY_LADDER.length)
    const costs = new Array<number>(QUALITY_LADDER.length)
    costs[edge] = p95 / P95_OF_COST
    for (let i = edge - 1; i >= 0; i--) costs[i] = costs[i + 1] * (1.2 + r())
    for (let i = edge + 1; i < costs.length; i++) costs[i] = costs[i - 1] * (0.3 + 0.6 * r())
    return costs
  }

  it('changes rung rarely, is rarely too slow, and rarely sits below the best rung it holds, over many phones', () => {
    const r = mulberry32(0xf1a9)
    const last = QUALITY_LADDER.length - 1
    // A rung whose every frame is under the pass mark holds for sure.
    const holds = (c: number) => c * 1.1 <= PASS_LIMIT_MS
    const seen = { flapProne: 0, atLine: 0, nearLine: 0, straddles: 0 }
    for (let trial = 0; trial < 400; trial++) {
      const kind = trial % 4
      const costs = kind === 0 ? randomCosts(r) : kind === 1 ? flapProneCosts(r) : nearLineCosts(r, kind === 2 ? 17.2 : 17.7)
      const best = costs.findIndex(holds)
      const target = best < 0 ? last : best
      // The rung above the best one fails while the best has room: the case that flaps.
      if (best > 0 && costs[best] * 1.1 <= HEADROOM_MS && !holds(costs[best - 1])) seen.flapProne++
      if (kind === 3) seen.atLine++
      if (kind === 2) seen.nearLine++
      if (costs.some(c => (c * 0.9 <= PASS_LIMIT_MS && c * 1.1 > PASS_LIMIT_MS) || (c * 0.9 <= HEADROOM_MS && c * 1.1 > HEADROOM_MS))) seen.straddles++

      // Judged on the second half, once the phone has had time to settle.
      const late = simulate(costs, 400, r).slice(200)
      const label = `costs ${costs.map(c => c.toFixed(2))}`
      const changes = late.filter((v, i) => i > 0 && v.rung !== late[i - 1].rung).length
      const tooSlow = late.filter(v => v.failed && v.rung !== last).length
      const belowBest = late.filter(v => v.rung > target).length
      expect(changes, label).toBeLessThanOrEqual(20)
      expect(tooSlow, label).toBeLessThanOrEqual(10)
      expect(belowBest, label).toBeLessThanOrEqual(20)
    }
    for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(80)
  })
})
