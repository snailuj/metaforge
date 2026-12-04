import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { GraphData } from '@/graph/types'
import { FOREST_RING } from '@/graph/forest'
import { mountCanvasGraph, screenOf, VIEW, type Mounted } from './testing/canvas-graph-harness'

const fire: GraphData = {
  nodes: [
    { id: 'fire', word: 'fire', relationType: 'central', val: 8, order: 0 },
    { id: 'blaze', word: 'blaze', relationType: 'synonym', val: 4, rarity: 'common', order: 1 },
    { id: 'flame', word: 'flame', relationType: 'synonym', val: 4, rarity: 'rare', order: 1 },
    { id: 'ember', word: 'ember', relationType: 'synonym', val: 4, rarity: 'common', order: 1 },
  ],
  links: [
    { source: 'fire', target: 'blaze', relationType: 'synonym', order: 1 },
    { source: 'fire', target: 'flame', relationType: 'synonym', order: 1 },
    { source: 'fire', target: 'ember', relationType: 'synonym', order: 1 },
  ],
}

let m: Mounted | null = null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  m?.el.remove()
  m = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('mf-canvas-graph start', () => {
  // Rule: the first picture shows the central word at the centre of the view,
  // with every shown word in view, drawn from a layout built with the forest ring.
  it('builds the layout with the forest ring, feeds it the graph and starts with the central word in the middle', async () => {
    m = await mountCanvasGraph({ graphData: fire })
    expect(m.layout.options?.ring).toEqual(FOREST_RING)
    expect(m.layout.setGraphCalls).toBe(1)
    const centre = screenOf(m.el, 'fire')
    expect(centre.x).toBeCloseTo(VIEW.width / 2, 3)
    expect(centre.y).toBeCloseTo(VIEW.height / 2, 3)
    for (const id of ['blaze', 'flame', 'ember']) {
      const p = screenOf(m.el, id)
      expect(p.x).toBeGreaterThan(0)
      expect(p.x).toBeLessThan(VIEW.width)
      expect(p.y).toBeGreaterThan(0)
      expect(p.y).toBeLessThan(VIEW.height)
    }
    expect(m.drawn.texts).toContain('fire')
  })
})
