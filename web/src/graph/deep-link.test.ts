import { describe, it, expect, vi, afterEach } from 'vitest'
import { buildLink, parseLink, sameLink, isPlainLink, isHomeHash, HOME_HASH, DEFAULT_HIDDEN_RELATIONS, MAX_LINK_WORDS, type LinkState } from './deep-link'
import type { Rarity, RelationType } from './types'

const base: LinkState = {
  home: 'run',
  from: 'run',
  open: [],
  hiddenRelations: DEFAULT_HIDDEN_RELATIONS,
  hiddenRarities: new Set<Rarity>(),
  forestId: null,
}
const state = (over: Partial<LinkState>): LinkState => ({ ...base, ...over })

afterEach(() => vi.restoreAllMocks())

describe('buildLink', () => {
  // A plain search builds exactly the address the app wrote before links held more than a word.
  it('writes a plain search as #/word/<word> and nothing else', () => {
    expect(buildLink(state({ home: 'fire', from: 'fire' })).hash).toBe('#/word/fire')
  })

  // The recipe lists first word, opened words in click order and home, in that fixed order.
  it('writes from, open and forest in a fixed order', () => {
    const { hash } = buildLink(state({ home: 'dash', from: 'run', open: ['sprint', 'dash'], forestId: 7 }))
    expect(hash).toBe('#/word/dash?from=run&open=sprint,dash&forest=7')
  })

  // The first searched word is stored only when the home word moved away from it.
  it('leaves from out when home is the first searched word', () => {
    expect(buildLink(state({ open: ['sprint'] })).hash).toBe('#/word/run?open=sprint')
  })

  // Only a change from the default filters is stored, so default links stay short.
  it('writes hide only when the hidden set differs from the default', () => {
    expect(buildLink(state({ hiddenRelations: new Set<RelationType>(['hyponym', 'hypernym', 'similar']) })).hash).toBe('#/word/run')
    expect(buildLink(state({ hiddenRelations: new Set<RelationType>(['hypernym']), hiddenRarities: new Set<Rarity>(['rare', 'common']) })).hash)
      .toBe('#/word/run?hide=broader,common,rare')
  })

  // Showing everything is a change from the default and is distinct from "no hide part".
  it('writes an empty hide when nothing is hidden', () => {
    expect(buildLink(state({ hiddenRelations: new Set<RelationType>() })).hash).toBe('#/word/run?hide=')
  })

  // A link holds at most MAX_LINK_WORDS opened words, and the builder says when it cut some.
  it('cuts open words at the cap and reports the cut', () => {
    const open = Array.from({ length: MAX_LINK_WORDS + 3 }, (_, i) => `w${i}`)
    const out = buildLink(state({ open }))
    expect(out.truncated).toBe(true)
    expect(out.hash.split('open=')[1].split(',')).toHaveLength(MAX_LINK_WORDS)
    expect(buildLink(state({ open: open.slice(0, MAX_LINK_WORDS) })).truncated).toBe(false)
  })
})

describe('parseLink', () => {
  // Links written before the recipe existed keep opening as a plain search.
  it('reads an old link as a home word and nothing else', () => {
    expect(parseLink('#/word/fire')).toEqual({ home: 'fire', from: null, open: [], hidden: null, forest: null })
  })

  // A hash that is not a word route is not a link.
  it('returns null for other hashes', () => {
    expect(parseLink('')).toBeNull()
    expect(parseLink('#/about')).toBeNull()
    expect(parseLink('#/word/')).toBeNull()
  })

  // Unknown keys, unknown hide names and a bad forest id never break a link.
  it('ignores unknown keys, unknown hide names and a non-positive-integer forest', () => {
    const link = parseLink('#/word/run?zz=1&hide=broader,jargon,rare&forest=0&open=a')
    expect(link).toMatchObject({ home: 'run', open: ['a'], forest: null })
    expect(link?.hidden).toEqual({ relations: new Set(['hypernym']), rarities: new Set(['rare']) })
    for (const bad of ['-3', '1.5', 'abc', '', '7x', '99999999999999999999']) {
      expect(parseLink(`#/word/run?forest=${bad}`)?.forest).toBeNull()
    }
    expect(parseLink('#/word/run?forest=12')?.forest).toBe(12)
  })

  // An absent hide part means "the default filters"; an empty one means "show everything".
  it('tells an absent hide from an empty one', () => {
    expect(parseLink('#/word/run')?.hidden).toBeNull()
    expect(parseLink('#/word/run?hide=')?.hidden).toEqual({ relations: new Set(), rarities: new Set() })
  })

  // A crafted link cannot make the app replay more than MAX_LINK_WORDS lookups.
  it('keeps the first MAX_LINK_WORDS opened words and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const open = Array.from({ length: MAX_LINK_WORDS + 5 }, (_, i) => `w${i}`).join(',')
    const link = parseLink(`#/word/run?open=${open}`)
    expect(link?.open).toHaveLength(MAX_LINK_WORDS)
    expect(link?.open[MAX_LINK_WORDS - 1]).toBe(`w${MAX_LINK_WORDS - 1}`)
    expect(warn).toHaveBeenCalled()
  })
})

describe('link round trip', () => {
  // Every word survives build then parse, however much punctuation it carries.
  it.each([
    ['ice cream'], ["can't"], ['mother-in-law'], ['a,b'], ['what?'], ['R&D'], ['c#'], ['50%'], ['naïve'], ['café'], ['日本語'], ['100% = ?&#,'],
  ])('keeps %s', word => {
    const link = parseLink(buildLink(state({ home: word, from: word, open: [word, `${word} x`, 'plain'] })).hash)
    expect(link?.home).toBe(word)
    expect(link?.open).toEqual([word, `${word} x`, 'plain'])
  })

  // from, hide and forest come back as written.
  it('keeps from, hide and forest', () => {
    const hash = buildLink(state({
      home: 'dash', from: "it's", open: ['a,b'], hiddenRelations: new Set<RelationType>(['hyponym']),
      hiddenRarities: new Set<Rarity>(['unusual']), forestId: 41,
    })).hash
    expect(parseLink(hash)).toEqual({
      home: 'dash', from: "it's", open: ['a,b'], forest: 41,
      hidden: { relations: new Set(['hyponym']), rarities: new Set(['unusual']) },
    })
  })
})

describe('sameLink', () => {
  // Two spellings of one recipe count as the same link, so a hash change we wrote ourselves is not replayed.
  it('compares what the link means, not how it was spelt', () => {
    expect(sameLink(parseLink('#/word/run?open=a,b&zz=1'), parseLink('#/word/run?open=a,b'))).toBe(true)
    expect(sameLink(parseLink('#/word/run?open=a,b'), parseLink('#/word/run?open=b,a'))).toBe(false)
    expect(sameLink(parseLink('#/word/run'), parseLink('#/word/run?hide='))).toBe(false)
    expect(sameLink(null, parseLink('#/word/run'))).toBe(false)
  })
})

describe('isPlainLink', () => {
  // Only a bare home word is plain; any other part, even an empty hide, asks for more than a search.
  it('is true for a bare word and false once any part is present', () => {
    expect(isPlainLink(parseLink('#/word/fire')!)).toBe(true)
    for (const q of ['from=a', 'open=a', 'hide=', 'forest=3']) expect(isPlainLink(parseLink(`#/word/fire?${q}`)!)).toBe(false)
    expect(isPlainLink(parseLink('#/word/fire?zz=1&forest=0')!)).toBe(true) // ignored parts do not count
  })
})

describe('isHomeHash', () => {
  // The front page has one address of its own, and an address with no hash at all means the same page.
  it('is true for the front page\'s own address and an empty one, and false for anything else', () => {
    expect(HOME_HASH).toBe('#/')
    for (const hash of ['#/', '', '#']) expect(isHomeHash(hash), hash).toBe(true)
    for (const hash of ['#/word/fire', '#/word/', '#//', '#/x', '#word']) expect(isHomeHash(hash), hash).toBe(false)
    expect(parseLink(HOME_HASH)).toBeNull() // never read as a word's link
  })
})
