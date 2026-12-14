import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  NODE_COLOURS, RARITY_COLOURS, DEFAULT_NODE_COLOUR, FORGE_TIER_COLOURS, FOREST_COLOURS,
  STAGE_BACKGROUND, labelColour, readableOpacity,
} from './colours'

// Vitest hands CSS to tests as empty modules, so the token file is read as text.
const tokens = readFileSync(resolve(__dirname, '../styles/tokens.css'), 'utf-8')

describe('colours', () => {
  it('exports NODE_COLOURS for each relation type', () => {
    expect(NODE_COLOURS.central).toBe('#d4af37')
    expect(NODE_COLOURS.synonym).toBeDefined()
    expect(NODE_COLOURS.hypernym).toBeDefined()
    expect(NODE_COLOURS.hyponym).toBeDefined()
    expect(NODE_COLOURS.similar).toBeDefined()
  })

  it('exports RARITY_COLOURS for each rarity tier', () => {
    expect(RARITY_COLOURS.common).toBe('#8bb89a')
    expect(RARITY_COLOURS.unusual).toBe('#c4956a')
    expect(RARITY_COLOURS.rare).toBe('#a88bc4')
  })

  it('exports DEFAULT_NODE_COLOUR', () => {
    expect(DEFAULT_NODE_COLOUR).toBe('#e8e0d4')
  })
})

describe('FORGE_TIER_COLOURS', () => {
  it('includes ironic tier', () => {
    expect(FORGE_TIER_COLOURS.ironic).toBeDefined()
  })

  it('includes complex tier', () => {
    expect(FORGE_TIER_COLOURS.complex).toBeDefined()
  })

  it('includes all seven tiers', () => {
    const tiers = ['legendary', 'complex', 'interesting', 'ironic', 'strong', 'obvious', 'unlikely'] as const
    for (const tier of tiers) {
      expect(FORGE_TIER_COLOURS[tier]).toBeDefined()
    }
  })
})

// Rule: labels are measured for contrast against the stage the canvas is drawn
// on. How far each dims is checked on what the canvas paints, in
// forest-look.test.ts (Labels-Stay-Readable).
describe('Labels-Stay-Readable: the stage and the label colours', () => {
  it('measures against the stage background token', () => {
    expect(tokens).toMatch(new RegExp(`--colour-bg-primary:\\s*${STAGE_BACKGROUND};`, 'i'))
  })

  it('dims every label colour, and keeps one too dark to read at full strength', () => {
    for (const c of [...Object.values(RARITY_COLOURS), DEFAULT_NODE_COLOUR, FOREST_COLOURS.hopLabel, FOREST_COLOURS.endpoint]) {
      expect(readableOpacity(c), c).toBeGreaterThan(0)
      expect(readableOpacity(c), c).toBeLessThan(1)
    }
    // #404040 on the stage is about 1.6:1 even at full strength.
    expect(readableOpacity('#404040')).toBe(1)
  })

  it("paints a hop's label in its own colour, the endpoint's white when lit, and every other label in its word's colour", () => {
    expect(labelColour('forest-hop', FOREST_COLOURS.hop, false)).toBe(FOREST_COLOURS.hopLabel)
    expect(labelColour('forest-hop', FOREST_COLOURS.hop, true)).toBe(FOREST_COLOURS.endpoint)
    for (const kind of ['common', 'unusual', 'rare', 'forest-endpoint'] as const) {
      expect(labelColour(kind, '#123456', false)).toBe('#123456')
      expect(labelColour(kind, '#123456', true)).toBe('#123456')
    }
  })
})
