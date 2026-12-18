import { describe, it, expect } from 'vitest'
import { BLOOM_MS, LABEL_FROM, REDUCED_BLOOM_MS, WAVE_GAP_MS, WAVE_SPAN_MS, bloomAt, newcomers, pruneBlooms, staggerStarts } from './bloom'
import type { GraphNode } from './types'

const look = (start: number | undefined, now: number, reducedMotion = false) => ({ ...bloomAt(start, now, reducedMotion) })

describe('bloomAt', () => {
  // Rule: a new word grows from nothing to full size and full opacity over
  // BLOOM_MS, easing out; its label shows only once the mark is LABEL_FROM grown.
  it('starts a new word at nothing and ends it at full size, opacity and label', () => {
    expect(look(1000, 1000)).toEqual({ scale: 0, alpha: 0, label: 0 })
    expect(look(1000, 1000 + BLOOM_MS)).toEqual({ scale: 1, alpha: 1, label: 1 })
    expect(look(1000, 5000)).toEqual({ scale: 1, alpha: 1, label: 1 })
  })

  it('is nothing while the word waits for its turn in the wave', () => {
    expect(look(1000, 960)).toEqual({ scale: 0, alpha: 0, label: 0 })
  })

  it('grows without a step back, faster at the start than at the end', () => {
    let last = -1
    for (let t = 0; t <= BLOOM_MS; t += 10) {
      const { scale } = look(0, t)
      expect(scale).toBeGreaterThanOrEqual(last)
      last = scale
    }
    // Ease-out: past half size by a quarter of the time, and the last quarter adds little.
    expect(look(0, BLOOM_MS / 4).scale).toBeGreaterThan(0.5)
    expect(1 - look(0, (3 * BLOOM_MS) / 4).scale).toBeLessThan(0.05)
  })

  it('holds the label back until the mark is most of the way grown', () => {
    let opened = -1
    for (let t = 0; t <= BLOOM_MS; t += 2) {
      const { scale, label } = look(0, t)
      expect(label).toBe(scale >= LABEL_FROM ? 1 : 0)
      if (label === 1 && opened < 0) opened = t
    }
    expect(opened).toBeGreaterThan(0)
    expect(opened).toBeLessThan(BLOOM_MS)
  })

  // Negative twin: a word with no bloom is drawn in full.
  it('draws a word with no bloom in full', () => {
    expect(look(undefined, 0)).toEqual({ scale: 1, alpha: 1, label: 1 })
  })

  // Rule: with reduced motion a new word is full size from its first frame and
  // only its opacity, label included, eases in over REDUCED_BLOOM_MS.
  it('under reduced motion keeps full size and fades the word and its label in', () => {
    expect(look(1000, 1000, true)).toEqual({ scale: 1, alpha: 0, label: 0 })
    const mid = look(1000, 1000 + REDUCED_BLOOM_MS / 2, true)
    expect(mid.scale).toBe(1)
    expect(mid.alpha).toBeGreaterThan(0)
    expect(mid.alpha).toBeLessThan(1)
    expect(mid.label).toBe(mid.alpha)
    expect(look(1000, 1000 + REDUCED_BLOOM_MS, true)).toEqual({ scale: 1, alpha: 1, label: 1 })
  })
})

describe('staggerStarts', () => {
  const startsOf = (n: number, now = 500) => {
    const into = new Map<string, number>()
    staggerStarts(Array.from({ length: n }, (_, i) => `w${i}`), now, into)
    return Array.from({ length: n }, (_, i) => into.get(`w${i}`)!)
  }

  // Rule: words of one wave start in arrival order, WAVE_GAP_MS apart, and the
  // whole wave starts within WAVE_SPAN_MS.
  it('starts a small wave one word every WAVE_GAP_MS, in arrival order', () => {
    expect(startsOf(4)).toEqual([500, 500 + WAVE_GAP_MS, 500 + 2 * WAVE_GAP_MS, 500 + 3 * WAVE_GAP_MS])
  })

  it('squeezes a big wave so its last word starts WAVE_SPAN_MS after its first', () => {
    const starts = startsOf(68)
    for (let i = 1; i < starts.length; i++) expect(starts[i]).toBeGreaterThan(starts[i - 1])
    expect(starts[0]).toBe(500)
    expect(starts[67]).toBeCloseTo(500 + WAVE_SPAN_MS, 6)
    // So the whole of a big search has bloomed inside about a second.
    expect(starts[67] + BLOOM_MS - 500).toBeLessThanOrEqual(1000)
  })

  // Negative twin: a wave of one starts at once.
  it('starts a lone word at once', () => {
    expect(startsOf(1)).toEqual([500])
  })

  it('leaves the starts of earlier waves alone', () => {
    const into = new Map([['old', 100]])
    staggerStarts(['a', 'b'], 500, into)
    expect([...into]).toEqual([['old', 100], ['a', 500], ['b', 500 + WAVE_GAP_MS]])
  })
})

describe('pruneBlooms', () => {
  // Rule: a finished bloom is forgotten, so the map holds only words still
  // growing or waiting, and says whether any remain.
  it('forgets finished blooms and keeps those still running or waiting', () => {
    const starts = new Map([['done', 0], ['running', 300], ['waiting', 900]])
    expect(pruneBlooms(starts, BLOOM_MS + 1, false)).toBe(true)
    expect([...starts.keys()]).toEqual(['running', 'waiting'])
  })

  it('says none remain once the last has finished', () => {
    const starts = new Map([['a', 0], ['b', 40]])
    expect(pruneBlooms(starts, 40 + BLOOM_MS, false)).toBe(false)
    expect(starts.size).toBe(0)
  })

  it('ends a reduced-motion bloom after its shorter fade', () => {
    const starts = new Map([['a', 0]])
    expect(pruneBlooms(starts, REDUCED_BLOOM_MS - 1, true)).toBe(true)
    expect(pruneBlooms(starts, REDUCED_BLOOM_MS, true)).toBe(false)
  })

  // Negative twin: nothing to bloom is at rest.
  it('is at rest with nothing in it', () => {
    expect(pruneBlooms(new Map(), 0, false)).toBe(false)
  })
})

describe('newcomers', () => {
  const node = (id: string, relationType: GraphNode['relationType'] = 'synonym'): GraphNode => ({ id, word: id, relationType, val: 1, order: 1 })

  // Rule: the words that bloom are those not on the graph before, in the order
  // the graph lists them; forest words keep their own streaming look.
  it('lists the words not seen before, in the order given', () => {
    const nodes = [node('fire', 'central'), node('blaze'), node('flame'), node('ember')]
    expect(newcomers(nodes, new Set(['blaze']))).toEqual(['fire', 'flame', 'ember'])
  })

  it('leaves out forest words', () => {
    expect(newcomers([node('blaze'), node('phoenix', 'metaphor')], new Set())).toEqual(['blaze'])
  })

  // Negative twin: a graph of words already seen has no newcomers.
  it('lists none when every word was seen', () => {
    expect(newcomers([node('a'), node('b')], new Set(['a', 'b']))).toEqual([])
  })
})
