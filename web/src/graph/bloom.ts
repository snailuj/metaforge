// Words-Bloom-In: a word that was not on the graph before grows from
// nothing to full size and opacity, one after another in the order the words
// arrived, so a new search or a glimpse wave fills in rather than blinking in
// as a batch. A line grows in with the less grown of its two words (frame.ts),
// so the web of lines does not appear before its words. Pure: the owner keeps
// a start time per word id and hands it here.
//
// What blooms: every word new to the graph, the first graph of a search
// included (that is the main case: every word of it is new). A word already
// on the graph never blooms again, so nothing shrinks or regrows when more
// words arrive. Forest words do not bloom: they stream in with a look of
// their own (pending, judged, fading; forest.ts), which a bloom would fight.
//
// Reduced motion: nothing grows. A new word is full size from its first frame
// and only fades in, label and all, over REDUCED_BLOOM_MS.

import type { GraphNode } from './types'

/** How long a word takes to grow to full size, ms. */
export const BLOOM_MS = 400
/** How long a word takes to fade in under reduced motion, ms. */
export const REDUCED_BLOOM_MS = 200
/** Words of one wave start this far apart, ms... */
export const WAVE_GAP_MS = 40
/** ...unless the wave is big: then they are squeezed so the last starts this long after the first, ms. */
export const WAVE_SPAN_MS = 600
/** The share of full size a mark reaches before its label starts to ease in (labels.ts eases it). */
export const LABEL_FROM = 0.7

/** How a word is drawn now: its size, its opacity and its label's opacity, each a share of full. */
export interface BloomLook {
  scale: number
  alpha: number
  label: number
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
// Cubic ease-out: quick to show, gentle to land.
const easeOut = (t: number) => 1 - (1 - t) ** 3

const scratch: BloomLook = { scale: 1, alpha: 1, label: 1 }

/**
 * How a word whose bloom starts at `start` (on the clock of `now`, ms) is
 * drawn at `now`. Undefined `start` means no bloom: full. Before `start` the
 * word waits its turn and is not drawn. Fills and returns `out`, which by
 * default is shared, so read it before the next call.
 */
export function bloomAt(start: number | undefined, now: number, reducedMotion: boolean, out: BloomLook = scratch): BloomLook {
  if (start === undefined) {
    out.scale = out.alpha = out.label = 1
  } else if (reducedMotion) {
    const a = easeOut(clamp01((now - start) / REDUCED_BLOOM_MS))
    out.scale = 1
    out.alpha = out.label = a
  } else {
    const g = easeOut(clamp01((now - start) / BLOOM_MS))
    out.scale = out.alpha = g
    out.label = g >= LABEL_FROM ? 1 : 0
  }
  return out
}

/**
 * Start one wave: each word in `ids`, in arrival order, from `now`,
 * WAVE_GAP_MS apart but never spread over more than WAVE_SPAN_MS. Written into
 * `into`, beside the starts of earlier waves. O(n).
 */
export function staggerStarts(ids: readonly string[], now: number, into: Map<string, number>): void {
  const gap = ids.length > 1 ? Math.min(WAVE_GAP_MS, WAVE_SPAN_MS / (ids.length - 1)) : 0
  for (let i = 0; i < ids.length; i++) into.set(ids[i], now + i * gap)
}

/** Forget every bloom that has finished by `now`, so `starts` stays small. True while any is still growing or waiting. O(n). */
export function pruneBlooms(starts: Map<string, number>, now: number, reducedMotion: boolean): boolean {
  const length = reducedMotion ? REDUCED_BLOOM_MS : BLOOM_MS
  for (const [id, start] of starts) if (now - start >= length) starts.delete(id)
  return starts.size > 0
}

/** The ids of `nodes` not in `seen`, in the order listed: the words that bloom. Forest words are left out (see the header). O(n). */
export function newcomers(nodes: readonly GraphNode[], seen: ReadonlySet<string>): string[] {
  const ids: string[] = []
  for (const n of nodes) if (!seen.has(n.id) && n.relationType !== 'metaphor') ids.push(n.id)
  return ids
}
