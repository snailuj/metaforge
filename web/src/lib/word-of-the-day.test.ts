import { describe, it, expect } from 'vitest'
import listText from './word-of-the-day.txt?raw'
import { parseWordList, wordForDay } from './word-of-the-day'

// Rule: everyone sees the same word for a whole UTC day, and the next UTC day
// moves to the next word in the list, wrapping at the end.
describe('wordForDay', () => {
  const words = ['anchor', 'ember', 'harbour']

  it('gives one word for every moment of a UTC day', () => {
    const start = wordForDay(words, new Date('2026-12-18T00:00:00Z'))
    const end = wordForDay(words, new Date('2026-12-18T23:59:59.999Z'))
    expect(start).not.toBeNull()
    expect(end).toBe(start)
  })

  it('moves to the next word at midnight UTC and wraps at the end', () => {
    const days = [0, 1, 2, 3].map((d) => wordForDay(words, new Date(Date.UTC(2026, 11, 18 + d))))
    const i = words.indexOf(days[0]!)
    expect(i).toBeGreaterThanOrEqual(0)
    expect(days).toEqual([0, 1, 2, 3].map((d) => words[(i + d) % words.length]))
  })

  it('works for dates before the list started', () => {
    expect(words).toContain(wordForDay(words, new Date('1999-06-01T12:00:00Z')))
  })

  it('gives null for an empty list', () => {
    expect(wordForDay([], new Date())).toBeNull()
  })
})

describe('parseWordList', () => {
  it('keeps one lower-case word per line and drops comments and blanks', () => {
    expect(parseWordList('# note\n Anchor \n\nember\n# x\n')).toEqual(['anchor', 'ember'])
  })

  it('drops repeats so no word comes round twice in one cycle', () => {
    expect(parseWordList('tide\nTide\nember')).toEqual(['tide', 'ember'])
  })
})

describe('the shipped list', () => {
  const list = parseWordList(listText)

  it('has words, each a plain single word the search box would accept', () => {
    expect(list.length).toBeGreaterThan(0)
    expect(list.filter((w) => !/^[a-z][a-z'-]*$/.test(w))).toEqual([])
  })
})
