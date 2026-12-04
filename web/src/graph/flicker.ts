// Streamed forest links that are still being judged flicker like lightning: each
// one holds a random brightness for a random short spell and sometimes throws a
// spark. Pure decisions, shared by both renderers; each renderer owns its clock
// and draws the result its own way.

import type { GraphLink } from './types'

/** How often the old renderer steps the flicker. The canvas renderer steps it no more often. */
export const STREAM_TICK_MS = 90
export const FLICKER_HOLD_MS = { min: 60, max: 260 }
export const FLICKER_ALPHA = { min: 0.08, max: 1 }
export const FLICKER_SPARK_CHANCE = 0.35

export interface FlickerSpell {
  alpha: number
  /** The clock time the spell ends. */
  until: number
}

const keys = new WeakMap<GraphLink, string>()

/** Names a forest link in a flicker map. Worked out once per link, then remembered. */
export function flickerKey(link: GraphLink): string {
  let key = keys.get(link)
  if (key === undefined) {
    key = JSON.stringify([link.metaphor!.forestSource, link.metaphor!.forestTarget])
    keys.set(link, key)
  }
  return key
}

/**
 * One flicker step at `now`. Every unjudged link keeps its spell until the spell
 * ends, then rolls a new one; a new spell may throw a spark. `more` says whether
 * anything is still unjudged or fading, so the caller knows to keep stepping.
 * The dice are rolled in a fixed order (brightness, length, spark) per new spell.
 * O(links).
 */
export function stepFlicker(
  links: readonly GraphLink[],
  previous: ReadonlyMap<string, FlickerSpell>,
  now: number,
  random: () => number = Math.random,
): { spells: Map<string, FlickerSpell>; sparks: GraphLink[]; more: boolean } {
  const spells = new Map<string, FlickerSpell>()
  const sparks: GraphLink[] = []
  let more = false
  for (const l of links) {
    const m = l.metaphor
    if (m?.stream === 'pending') {
      more = true
      const key = flickerKey(l)
      let spell = previous.get(key)
      if (!spell || now >= spell.until) {
        spell = {
          alpha: Math.round((FLICKER_ALPHA.min + random() * (FLICKER_ALPHA.max - FLICKER_ALPHA.min)) * 100) / 100,
          until: now + FLICKER_HOLD_MS.min + random() * (FLICKER_HOLD_MS.max - FLICKER_HOLD_MS.min),
        }
        if (random() < FLICKER_SPARK_CHANCE) sparks.push(l)
      }
      spells.set(key, spell)
    } else if (m?.stream === 'fading' && (m.fadeUntil ?? 0) > now) {
      more = true
    }
  }
  return { spells, sparks, more }
}
