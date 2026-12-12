import type { ForgeTier, Rarity, RelationType } from './types'
import type { NodeKind } from './frame'

/** Colour map for node relation types — used in results panel word chips. */
export const NODE_COLOURS: Record<RelationType, string> = {
  central: '#d4af37',
  synonym: '#c4956a',
  hypernym: '#8b6f47',
  hyponym: '#6a8b6f',
  similar: '#7a6a8b',
  metaphor: '#5cc8e0',
}

/** Colour map for rarity tiers — used for 3D graph nodes, edges, and filter UI. */
export const RARITY_COLOURS: Record<Rarity, string> = {
  common: '#8bb89a',
  unusual: '#c4956a',
  rare: '#a88bc4',
}

/** Colour map for forge tiers — used in results panel and future forge UI. */
export const FORGE_TIER_COLOURS: Record<ForgeTier, string> = {
  legendary: '#d4af37',   // Gold — best metaphors
  complex: '#c49a6c',     // Amber — simultaneously alike and opposed
  interesting: '#6a8b6f', // Green — wild cards
  ironic: '#8b4a6f',      // Magenta — ironic contrast metaphors
  strong: '#c4956a',      // Copper — solid matches
  obvious: '#8b6f47',     // Russet — too close
  unlikely: '#6b6560',    // Slate — weak
}

export const DEFAULT_NODE_COLOUR = '#e8e0d4'

/**
 * Metaphor forest palette for the WebGL scene (mirrored as --colour-forest-*
 * tokens in styles/tokens.css for the panel). Cosmic theme: the source keeps the
 * central gold, branches are cold aether cyan, endpoints are white-hot stars at
 * the branch tips, hops are the dimmer teal joints between them.
 */
export const FOREST_COLOURS = {
  branch: '#5cc8e0',
  spark: '#e8fbff',
  endpoint: '#dff9ff',
  hop: '#3e9db3',
  hopLabel: '#8fd3e3',
  live: '#d4af37',
} as const

/** A hex colour at the given alpha, as rgba(). The graph library multiplies
 *  this alpha into the material opacity, which is how marks are dimmed. */
export function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/** The stage the canvas is drawn over: --colour-bg-primary, which mf-force-graph's .stage paints. */
export const STAGE_BACKGROUND = '#1a1a2e'

/** The least contrast a label keeps against the stage: the UX floor for text under 18px, as every label is. */
export const TEXT_CONTRAST = 4.5

const rgbOf = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
const linear = (v: number) => {
  const c = v / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const luminance = ([r, g, b]: readonly number[]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)

/** WCAG contrast of `hex` painted at `alpha` over `under`, blended as the canvas blends it, against `under` itself. */
function contrastOver(hex: string, alpha: number, under: string): number {
  const fg = rgbOf(hex)
  const bg = rgbOf(under)
  const a = luminance(fg.map((v, i) => bg[i] + (v - bg[i]) * alpha))
  const b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

const readable = new Map<string, number>()

/**
 * The faintest a label in `hex` can be painted, in hundredths, and still meet
 * TEXT_CONTRAST against the stage; 1 when even full strength falls short. The
 * halo or plate behind a label is darker than the stage in every channel, so
 * the bare stage is the worst case. Worked out once per colour.
 */
export function readableOpacity(hex: string): number {
  let alpha = readable.get(hex)
  if (alpha === undefined) {
    alpha = 1
    for (let h = 1; h < 100; h++) {
      if (contrastOver(hex, h / 100, STAGE_BACKGROUND) >= TEXT_CONTRAST) {
        alpha = h / 100
        break
      }
    }
    readable.set(hex, alpha)
  }
  return alpha
}

/**
 * The colour a word's label text is painted in: a hop's label has its own
 * colour, the endpoint's white when lit, and every other label takes its
 * word's colour. Not the centre's, whose text is dark on its gold pill.
 */
export function labelColour(kind: NodeKind, colour: string, lit: boolean): string {
  if (kind !== 'forest-hop') return colour
  return lit ? FOREST_COLOURS.endpoint : FOREST_COLOURS.hopLabel
}
