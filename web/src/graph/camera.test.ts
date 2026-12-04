import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import { createCamera, look, project, MAX_PITCH } from './camera'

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

describe('Camera-Projects-Once: turning by an angle and back returns every word to the same screen point', () => {
  const start = createCamera({ x: 10, y: 20, z: 40, yaw: 0.3, pitch: -0.2, width: 390, height: 844 })

  it('returns each of many words to its screen point after a turn and the opposite turn', () => {
    let compared = 0
    let moved = 0
    for (let i = 0; i < 200; i++) {
      const dYaw = between(-3, 3)
      const dPitch = between(-0.5, 0.5) // stays inside the pitch limit from -0.2
      const turned = look(start, dYaw, dPitch)
      const back = look(turned, -dYaw, -dPitch)
      for (let k = 0; k < 10; k++) {
        const pt = randomPoint(200)
        const before = project(start, pt.x, pt.y, pt.z, 3)
        const after = project(back, pt.x, pt.y, pt.z, 3)
        const mid = project(turned, pt.x, pt.y, pt.z, 3)
        if (before && mid && Math.abs(before.x - mid.x) + Math.abs(before.y - mid.y) > 1) moved++
        expect(after === null).toBe(before === null)
        if (!before || !after) continue
        compared++
        expect(after.x).toBeCloseTo(before.x, 3)
        expect(after.y).toBeCloseTo(before.y, 3)
        expect(after.depth).toBeCloseTo(before.depth, 3)
      }
    }
    expect(compared).toBeGreaterThan(300)
    expect(moved).toBeGreaterThan(100) // the turn really changed the picture
  })

  it('keeps pitch just inside straight up and straight down, however far it is pushed', () => {
    const up = look(start, 0, 10)
    const down = look(start, 0, -10)
    expect(up.pitch).toBe(MAX_PITCH)
    expect(down.pitch).toBe(-MAX_PITCH)
    expect(MAX_PITCH).toBeLessThan(Math.PI / 2)
    expect(MAX_PITCH).toBeGreaterThan(Math.PI / 2 - 0.05)
  })

  it('does not change the camera it was given', () => {
    const copy = { ...start }
    look(start, 1, 0.1)
    expect(start).toEqual(copy)
  })
})
