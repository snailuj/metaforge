import type { LookupResult } from '@/types/api'

/**
 * A stand-in for `lookupWords` in tests, built on a one-word lookup. Like the
 * server, it lists a word with no senses under `missing`, names each result
 * for the word asked, and fails the whole call if any one lookup fails.
 */
export function lookupsFrom(one: (word: string) => Promise<LookupResult>) {
  return async (words: string[]): Promise<{ results: LookupResult[]; missing: string[] }> => {
    const found = await Promise.all(words.map(one))
    return {
      results: found.flatMap((r, i) => (r.senses.length > 0 ? [{ ...r, word: words[i] }] : [])),
      missing: words.filter((_, i) => found[i].senses.length === 0),
    }
  }
}
