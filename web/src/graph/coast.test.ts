import { describe, it, expect } from 'vitest'
import { createCoast } from './coast'

describe('coast: a turn is paid out over frames and comes to rest', () => {
  const drain = (coast: ReturnType<typeof createCoast>, dt: number) => {
    const out = { a: 0, b: 0 }
    const paid: number[] = []
    let sumA = 0, sumB = 0, more = true, frames = 0
    while (more && frames++ < 10000) {
      more = coast.take(dt, out)
      paid.push(out.a)
      sumA += out.a
      sumB += out.b
    }
    return { paid, sumA, sumB, frames }
  }

  it('pays out exactly what was owed, whatever the frame rate', () => {
    for (const dt of [4, 8, 16, 33, 100]) {
      const coast = createCoast()
      coast.push(1.25, -0.5)
      const { sumA, sumB } = drain(coast, dt)
      expect(sumA).toBeCloseTo(1.25, 9)
      expect(sumB).toBeCloseTo(-0.5, 9)
      expect(coast.owed).toBe(false)
    }
  })

  it('does not stop dead: the turn goes on after the last push, each frame smaller than the one before', () => {
    const coast = createCoast()
    coast.push(1, 0)
    const { paid } = drain(coast, 16)
    expect(paid.length).toBeGreaterThan(10)
    // All but the last, which also pays the small remainder.
    for (let i = 1; i < paid.length - 1; i++) expect(paid[i]).toBeLessThan(paid[i - 1])
  })

  it('takes about the same time to settle at 60 and 120 frames a second', () => {
    const at60 = createCoast()
    at60.push(1, 0)
    const at120 = createCoast()
    at120.push(1, 0)
    const ms60 = drain(at60, 1000 / 60).frames * (1000 / 60)
    const ms120 = drain(at120, 1000 / 120).frames * (1000 / 120)
    expect(Math.abs(ms60 - ms120)).toBeLessThan(40)
  })

  it('clear forgets what is owed, and a turn that is not a number is not owed', () => {
    const coast = createCoast()
    coast.push(1, 1)
    coast.clear()
    expect(coast.owed).toBe(false)
    coast.push(NaN, 1)
    expect(coast.owed).toBe(false)
    const out = { a: 9, b: 9 }
    expect(coast.take(16, out)).toBe(false)
    expect(out).toEqual({ a: 0, b: 0 })
  })
})
