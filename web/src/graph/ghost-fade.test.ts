import { describe, it, expect } from 'vitest'
import { ghostFade, ghostAlphas, ghostFadesFor, GHOST_FADE_STEP } from './ghost-fade'

describe('ghostFade', () => {
  const ref = 200 // the default view's camera distance

  it('is 0 at or beyond the default view distance', () => {
    expect(ghostFade(ref, ref)).toBe(0)
    expect(ghostFade(ref * 3, ref)).toBe(0)
  })

  it('is 1 once the camera is close', () => {
    expect(ghostFade(ref * 0.3, ref)).toBe(1)
    expect(ghostFade(1, ref)).toBe(1)
  })

  it('rises steadily as the camera closes in', () => {
    const levels = [1, 0.85, 0.7, 0.55, 0.4].map(f => ghostFade(ref * f, ref))
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeGreaterThan(levels[i - 1])
  })

  it('moves in fixed steps, so the renderer only re-colours when a ghost crosses one', () => {
    for (const f of [0.31, 0.42, 0.5, 0.63, 0.77, 0.9]) {
      const level = ghostFade(ref * f, ref)
      expect(Math.abs(level / GHOST_FADE_STEP - Math.round(level / GHOST_FADE_STEP))).toBeLessThan(1e-9)
    }
  })

  it('treats an unknown reference distance as the far end', () => {
    expect(ghostFade(50, 0)).toBe(0)
  })
})

describe('ghostAlphas', () => {
  it('keeps node and label as faint as the ghost edge when far', () => {
    const far = ghostAlphas(0)
    expect(far.node).toBeLessThanOrEqual(0.06)
    expect(far.label).toBeLessThanOrEqual(0.06)
    expect(far.edge).toBeLessThanOrEqual(far.node)
  })

  it('brings all three up together, the edge no brighter than a full edge', () => {
    const near = ghostAlphas(1)
    expect(near.node).toBeGreaterThanOrEqual(0.6)
    expect(near.label).toBeGreaterThanOrEqual(0.6)
    expect(near.edge).toBeLessThanOrEqual(0.15)
    const mid = ghostAlphas(0.5)
    expect(mid.node).toBeGreaterThan(ghostAlphas(0).node)
    expect(mid.node).toBeLessThan(near.node)
  })
})

// Rule: a ghost's fade follows its distance from the eye; the map is only
// rebuilt when some ghost crosses a step, so a renderer re-colours only then.
describe('ghostFadesFor', () => {
  const ref = 200
  type P = { id: string; ghost?: boolean; at?: [number, number, number] }
  const at = (n: P, out: { x: number; y: number; z: number }) => {
    if (!n.at) return false
    ;[out.x, out.y, out.z] = n.at
    return true
  }
  const eye = { x: 0, y: 0, z: 0 }

  it('fades each placed ghost by its distance from the eye, and skips solid and unplaced words', () => {
    const nodes: P[] = [
      { id: 'near', ghost: true, at: [0, 0, ref * 0.3] },
      { id: 'far', ghost: true, at: [ref * 2, 0, 0] },
      { id: 'solid', at: [0, 0, 1] },
      { id: 'unplaced', ghost: true },
    ]
    const fades = ghostFadesFor(nodes, at, eye, ref, new Map())!
    expect([...fades.entries()]).toEqual([['near', 1], ['far', 0]])
  })

  it('answers null while no ghost crosses a step, and a new map once one does', () => {
    const nodes: P[] = [{ id: 'g', ghost: true, at: [0, 0, ref * 0.6] }]
    const first = ghostFadesFor(nodes, at, eye, ref, new Map())!
    expect(ghostFadesFor(nodes, at, { x: 0, y: 0, z: 0.01 }, ref, first)).toBeNull()
    const nearer = ghostFadesFor(nodes, at, { x: 0, y: 0, z: ref * 0.25 }, ref, first)!
    expect(nearer.get('g')).toBeGreaterThan(first.get('g')!)
  })

  // Rule: a caller can hand in a spare map to fill, so a moving camera need not
  // allocate a map a frame; the spare holds only this call's ghosts.
  it('fills and returns the spare map it is given, emptied of anything stale', () => {
    const nodes: P[] = [{ id: 'g', ghost: true, at: [0, 0, ref * 0.6] }]
    const first = ghostFadesFor(nodes, at, eye, ref, new Map())!
    const spare = new Map([['stale', 0.5]])
    const nearer = ghostFadesFor(nodes, at, { x: 0, y: 0, z: ref * 0.25 }, ref, first, spare)
    expect(nearer).toBe(spare)
    expect([...spare.keys()]).toEqual(['g'])
    expect(() => ghostFadesFor(nodes, at, eye, ref, first, first)).toThrow()
  })

  it('answers a new map when a ghost leaves', () => {
    const before = new Map([['gone', 0.5]])
    expect(ghostFadesFor([], at, eye, ref, before)).toEqual(new Map())
  })
})
