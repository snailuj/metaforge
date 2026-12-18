const DAY_MS = 86_400_000
// Day 0 of the cycle. Any fixed date works; this one only sets which word comes first.
const CYCLE_START = Date.UTC(2026, 0, 1)

/** One lower-case word per line, in file order; `#` lines, blanks and repeats are dropped. */
export function parseWordList(text: string): string[] {
  const words = text.split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith('#'))
  return [...new Set(words)]
}

/** The word for the UTC day holding `date`: one word a day for everyone, wrapping at the list's end. */
export function wordForDay(words: readonly string[], date: Date): string | null {
  if (words.length === 0) return null
  const day = Math.floor((date.getTime() - CYCLE_START) / DAY_MS)
  return words[((day % words.length) + words.length) % words.length]
}
