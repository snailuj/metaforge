import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import { createCamera, project } from './camera'

const rand = mulberry32(0xcafe)
const between = (lo: number, hi: number) => lo + (hi - lo) * rand()
const randomPoint = (spread = 300) => ({ x: between(-spread, spread), y: between(-spread, spread), z: between(-spread, spread) })

describe('Camera-Projects-Once: a nearer word never draws smaller than a farther one, and a word behind the viewer is never drawn', () => {
  const cam = createCamera({ x: 5, y: -3, z: 120, width: 800, height: 600 })

  it('puts a word straight ahead at the centre of the viewport, at its depth', () => {
    const p = project(cam, 5, -3, 20, 1)
    expect(p).not.toBeNull()
    expect(p!.x).toBeCloseTo(400, 6)
    expect(p!.y).toBeCloseTo(300, 6)
    expect(p!.depth).toBeCloseTo(100, 6)
  })

  it('never returns a point behind the near plane, and does return the ones in front', () => {
    let drawn = 0
    let dropped = 0
    for (let i = 0; i < 2000; i++) {
      const pt = randomPoint()
      const p = project(cam, pt.x, pt.y, pt.z, 1)
      // Looking down -z from z=120: in front means z < 120 - near.
      const inFront = 120 - pt.z >= cam.near
      if (inFront) {
        expect(p).not.toBeNull()
        drawn++
      } else {
        expect(p).toBeNull()
        dropped++
      }
    }
    expect(drawn).toBeGreaterThan(200)
    expect(dropped).toBeGreaterThan(200)
  })

  it('draws a nearer word at least as large as a farther one of the same size', () => {
    let pairs = 0
    for (let i = 0; i < 2000; i++) {
      const a = project(cam, ...Object.values(randomPoint()) as [number, number, number], 2)
      const b = project(cam, ...Object.values(randomPoint()) as [number, number, number], 2)
      if (!a || !b || a.depth === b.depth) continue
      pairs++
      const [near, far] = a.depth < b.depth ? [a, b] : [b, a]
      expect(near.radius).toBeGreaterThan(far.radius)
    }
    expect(pairs).toBeGreaterThan(500)
  })
})
