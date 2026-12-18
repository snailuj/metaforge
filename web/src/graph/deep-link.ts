// The address-bar recipe for a graph (docs/plans/2026-12-16-deep-links.md):
//   #/word/<home>[?from=<first word>][&open=<w1>,<w2>,...][&hide=<names>][&forest=<id>]
// Pure: mf-app builds a link from its state and replays a parsed one. A plain
// search is still exactly #/word/<word>, so links written before the recipe keep working.

import type { Rarity, RelationType } from './types'

/** Opened words a link holds or replays; keeps links short and bounds the lookups a crafted link can start. */
export const MAX_LINK_WORDS = 50

// Synonyms always show; these join them only when ticked on the results panel.
export const DEFAULT_HIDDEN_RELATIONS: ReadonlySet<RelationType> = new Set(['hyponym', 'hypernym', 'similar'])

// Plain words for the links. A fixed table, not the UI labels, so changing the
// copy never breaks a link already shared.
const RELATION_NAMES: ReadonlyArray<readonly [RelationType, string]> = [
  ['hypernym', 'broader'],
  ['hyponym', 'narrower'],
  ['similar', 'similar'],
]
const RARITY_NAMES: readonly Rarity[] = ['common', 'unusual', 'rare']

export interface LinkState {
  home: string
  /** The first searched word. */
  from: string
  /** Words opened by a click, in click order, without the first searched word. */
  open: readonly string[]
  hiddenRelations: ReadonlySet<RelationType>
  hiddenRarities: ReadonlySet<Rarity>
  forestId: number | null
}

export interface ParsedLink {
  home: string
  from: string | null
  open: string[]
  /** null when the link has no hide part: the default filters apply. */
  hidden: { relations: ReadonlySet<RelationType>; rarities: ReadonlySet<Rarity> } | null
  forest: number | null
}

const sameSet = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean => a.size === b.size && [...a].every(x => b.has(x))

function hideValue(relations: ReadonlySet<RelationType>, rarities: ReadonlySet<Rarity>): string | null {
  if (rarities.size === 0 && sameSet(relations, DEFAULT_HIDDEN_RELATIONS)) return null
  return [
    ...RELATION_NAMES.filter(([kind]) => relations.has(kind)).map(([, name]) => name),
    ...RARITY_NAMES.filter(r => rarities.has(r)),
  ].join(',')
}

export function buildLink(s: LinkState): { hash: string; truncated: boolean } {
  const open = s.open.slice(0, MAX_LINK_WORDS)
  const parts: string[] = []
  if (s.from !== s.home) parts.push(`from=${encodeURIComponent(s.from)}`)
  if (open.length > 0) parts.push(`open=${open.map(encodeURIComponent).join(',')}`)
  const hide = hideValue(s.hiddenRelations, s.hiddenRarities)
  if (hide !== null) parts.push(`hide=${hide}`)
  if (s.forestId !== null) parts.push(`forest=${s.forestId}`)
  const query = parts.length > 0 ? `?${parts.join('&')}` : ''
  return { hash: `#/word/${encodeURIComponent(s.home)}${query}`, truncated: s.open.length > open.length }
}

function decoded(raw: string): string | null {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

function parseOpen(value: string): string[] {
  // Split before decoding: a word's own comma is %2C, which URLSearchParams would turn back into a separator.
  const words = value.split(',').map(decoded).filter((w): w is string => !!w)
  if (words.length > MAX_LINK_WORDS) console.warn('[deep-link] too many opened words; the rest are ignored', { n: words.length })
  return words.slice(0, MAX_LINK_WORDS)
}

function parseHide(value: string): NonNullable<ParsedLink['hidden']> {
  const names = value.split(',')
  return {
    relations: new Set(RELATION_NAMES.filter(([, name]) => names.includes(name)).map(([kind]) => kind)),
    rarities: new Set(RARITY_NAMES.filter(r => names.includes(r))),
  }
}

function parseForest(value: string): number | null {
  if (!/^\d+$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export function parseLink(hash: string): ParsedLink | null {
  const match = hash.match(/^#\/word\/([^?]+)(?:\?(.*))?$/)
  const home = match ? decoded(match[1]) : null
  if (!match || !home) return null
  const link: ParsedLink = { home, from: null, open: [], hidden: null, forest: null }
  // Parsed by hand: see parseOpen.
  for (const part of (match[2] ?? '').split('&')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    const key = part.slice(0, eq)
    const value = part.slice(eq + 1)
    if (key === 'from') link.from = decoded(value) || null
    else if (key === 'open') link.open = parseOpen(value)
    else if (key === 'hide') link.hidden = parseHide(value)
    else if (key === 'forest') link.forest = parseForest(value)
  }
  return link
}

/** Whether two parsed links mean the same recipe, however each was spelt. */
export function sameLink(a: ParsedLink | null, b: ParsedLink | null): boolean {
  if (!a || !b) return false
  const hidden = (l: ParsedLink) => l.hidden && { r: [...l.hidden.relations].sort(), q: [...l.hidden.rarities].sort() }
  return JSON.stringify([a.home, a.from, a.open, hidden(a), a.forest]) === JSON.stringify([b.home, b.from, b.open, hidden(b), b.forest])
}

/** A link with only a home word: it opens as a plain search, whatever the graph on screen. */
export function isPlainLink(l: ParsedLink): boolean {
  return l.from === null && l.open.length === 0 && l.hidden === null && l.forest === null
}

/** The front page's own address: no word, no graph. */
export const HOME_HASH = '#/'

/** Whether an address means the front page. A visit that starts with no hash is on it too. */
export function isHomeHash(hash: string): boolean {
  return hash === HOME_HASH || hash === '' || hash === '#'
}
