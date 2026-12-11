import { describe, it, expect } from 'vitest'
import type { GraphLink, MetaphorLinkInfo } from './types'
import { flickerKey, stepFlicker, FLICKER_ALPHA, FLICKER_HOLD_MS, type FlickerSpell } from './flicker'

const link = (target: string, metaphor?: Partial<MetaphorLinkInfo>): GraphLink => ({
  source: 'patience', target, relationType: 'synonym', order: 1,
  metaphor: metaphor ? { forestSource: 'patience', forestTarget: target, grounds: [], pathKeys: [], ...metaphor } as MetaphorLinkInfo : undefined,
})

/** Dice that roll the given numbers in turn, then 0.5 for ever. */
const dice = (...rolls: number[]) => () => (rolls.length ? rolls.shift()! : 0.5)

// Rule: an unjudged link holds a random brightness for a random short spell and
// sometimes throws a spark; a judged link never flickers.
describe('stepFlicker', () => {
  it('gives an unjudged link a spell inside the flicker ranges, and nothing to a judged one', () => {
    const pending = link('tide pool', { stream: 'pending' })
    const kept = link('glacier', { stream: 'kept' })
    const { spells, more } = stepFlicker([pending, kept, link('blaze')], new Map(), 1000, dice(0, 1, 0.9))
    expect([...spells.keys()]).toEqual([flickerKey(pending)])
    const spell = spells.get(flickerKey(pending))!
    expect(spell.alpha).toBe(FLICKER_ALPHA.min)
    expect(spell.until).toBe(1000 + FLICKER_HOLD_MS.max)
    expect(more).toBe(true)
  })

  it('keeps a spell until it runs out, then rolls a new one', () => {
    const pending = link('tide pool', { stream: 'pending' })
    const held: FlickerSpell = { alpha: 0.42, until: 1100 }
    const before = new Map([[flickerKey(pending), held]])
    expect(stepFlicker([pending], before, 1099, dice(0, 0, 0)).spells.get(flickerKey(pending))).toBe(held)
    const next = stepFlicker([pending], before, 1100, dice(1, 0, 0.9)).spells.get(flickerKey(pending))!
    expect(next.alpha).toBe(FLICKER_ALPHA.max)
    expect(next.until).toBe(1100 + FLICKER_HOLD_MS.min)
  })

  it('throws a spark only when a new spell starts and the dice fall under the chance', () => {
    const pending = link('tide pool', { stream: 'pending' })
    expect(stepFlicker([pending], new Map(), 0, dice(0.5, 0.5, 0.1)).sparks).toEqual([pending])
    expect(stepFlicker([pending], new Map(), 0, dice(0.5, 0.5, 0.9)).sparks).toEqual([])
    const held = new Map([[flickerKey(pending), { alpha: 0.5, until: 50 }]])
    expect(stepFlicker([pending], held, 10, dice(0, 0, 0)).sparks).toEqual([])
  })

  it('drops the spell of a link that is no longer unjudged', () => {
    const pending = link('tide pool', { stream: 'pending' })
    const before = new Map([[flickerKey(pending), { alpha: 0.5, until: 9999 }]])
    const judged = { ...pending, metaphor: { ...pending.metaphor!, stream: 'kept' as const } }
    expect(stepFlicker([judged], before, 0).spells.size).toBe(0)
  })

  it('runs on while a dropped link is still fading, and stops once nothing is unjudged or fading', () => {
    const fading = link('sandbar', { stream: 'fading', fadeUntil: 600 })
    expect(stepFlicker([fading], new Map(), 599).more).toBe(true)
    expect(stepFlicker([fading], new Map(), 600).more).toBe(false)
    expect(stepFlicker([link('glacier', { stream: 'kept' }), link('blaze')], new Map(), 0).more).toBe(false)
  })
})
