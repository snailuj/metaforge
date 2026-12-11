import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import { createCamera, segmentProjector, type Segment, DEFAULT_FOV, flyTo, look, lookAt, move, project, resize, step, FLY_DISTANCE, MAX_PITCH, fitDistance } from './camera'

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

describe('Camera-Projects-Once: a move is in the camera\'s own frame', () => {
  // Independent oracle: rotate the camera axes by pitch about x, then yaw about y (positive yaw turns right).
  const rotate = (v: [number, number, number], yaw: number, pitch: number): [number, number, number] => {
    const [x, y0, z0] = v
    const y = y0 * Math.cos(pitch) - z0 * Math.sin(pitch)
    const z = y0 * Math.sin(pitch) + z0 * Math.cos(pitch)
    return [x * Math.cos(yaw) - z * Math.sin(yaw), y, x * Math.sin(yaw) + z * Math.cos(yaw)]
  }

  it('moves forward, right and up along the axes the picture is drawn with', () => {
    let checked = 0
    for (let i = 0; i < 300; i++) {
      const cam = createCamera({ ...randomPoint(100), yaw: between(-6, 6), pitch: between(-1.4, 1.4), width: 800, height: 600 })
      const [f, r, u] = [between(5, 80), between(-40, 40), between(-40, 40)]
      const to = move(cam, f, r, u)
      const F = rotate([0, 0, -1], cam.yaw, cam.pitch)
      const R = rotate([1, 0, 0], cam.yaw, cam.pitch)
      const U = rotate([0, 1, 0], cam.yaw, cam.pitch)
      expect(to.x).toBeCloseTo(cam.x + f * F[0] + r * R[0] + u * U[0], 6)
      expect(to.y).toBeCloseTo(cam.y + f * F[1] + r * R[1] + u * U[1], 6)
      expect(to.z).toBeCloseTo(cam.z + f * F[2] + r * R[2] + u * U[2], 6)
      // And the picture agrees: from where the camera was, the spot it moved to
      // sits f ahead, offset right and up by the same ratios.
      const p = project(cam, to.x, to.y, to.z, 1)!
      const k = 600 / 2 / Math.tan((cam.fov * Math.PI) / 360) / f
      expect(p.depth).toBeCloseTo(f, 6)
      expect(p.x).toBeCloseTo(400 + r * k, 4)
      expect(p.y).toBeCloseTo(300 - u * k, 4)
      checked++
    }
    expect(checked).toBe(300)
  })

  it('keeps the way it faces and cancels a guided move', () => {
    const cam = { ...createCamera({ yaw: 1, pitch: 0.2 }), flight: { from: createCamera(), to: createCamera(), start: 0, duration: 1 } as never }
    const moved = move(cam, 1, 1, 1)
    expect([moved.yaw, moved.pitch]).toEqual([1, 0.2])
    expect(moved.flight).toBeNull()
  })
})

describe('Camera-Projects-Once: resizing keeps what the viewer sees', () => {
  it('keeps a word centred and the same fraction of the viewport height after a resize', () => {
    let checked = 0
    for (let i = 0; i < 200; i++) {
      const cam = createCamera({ ...randomPoint(100), yaw: between(-3, 3), pitch: between(-1, 1), width: 800, height: 600 })
      const ahead = move(cam, between(10, 100), 0, 0)
      const [w, h] = [between(200, 2000), between(200, 2000)]
      const other = resize(cam, w, h)
      expect([other.width, other.height]).toEqual([w, h])
      const a = project(cam, ahead.x, ahead.y, ahead.z, 2)!
      const b = project(other, ahead.x, ahead.y, ahead.z, 2)!
      expect(b.x).toBeCloseTo(other.width / 2, 4)
      expect(b.y).toBeCloseTo(other.height / 2, 4)
      expect(b.radius / other.height).toBeCloseTo(a.radius / cam.height, 6)
      expect(b.depth).toBeCloseTo(a.depth, 6)
      expect(other.width).not.toBe(cam.width)
      checked++
    }
    expect(checked).toBe(200)
  })

  it('ignores a size that is not a positive number, which would collapse the picture', () => {
    const cam = createCamera({ width: 800, height: 600 })
    for (const [w, h] of [[0, 600], [800, 0], [-1, 5], [NaN, 5], [5, Infinity]]) {
      const same = resize(cam, w, h)
      expect([same.width, same.height]).toEqual([800, 600])
    }
  })
})

describe('Camera-Projects-Once: looking at a word puts it at the centre of the view', () => {
  it('centres any word that is not straight above or below', () => {
    let checked = 0
    for (let i = 0; i < 300; i++) {
      const cam = createCamera({ ...randomPoint(100), yaw: between(-3, 3), pitch: between(-1, 1) })
      const target = randomPoint(300)
      const horizontal = Math.hypot(target.x - cam.x, target.z - cam.z)
      if (horizontal < 1) continue
      const turned = lookAt(cam, target)
      const p = project(turned, target.x, target.y, target.z, 1)
      expect(p).not.toBeNull()
      expect(p!.x).toBeCloseTo(turned.width / 2, 3)
      expect(p!.y).toBeCloseTo(turned.height / 2, 3)
      checked++
    }
    expect(checked).toBeGreaterThan(250)
  })

  it('stays put when the target is where the camera is', () => {
    const cam = createCamera({ x: 1, y: 2, z: 3, yaw: 0.5, pitch: 0.1 })
    expect(lookAt(cam, { x: 1, y: 2, z: 3 })).toEqual(cam)
  })
})

describe('Camera-Projects-Once: a guided move ends facing the word from a fixed distance', () => {
  const dist = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
  const turnBetween = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
  const randomCam = () => createCamera({ ...randomPoint(200), yaw: between(-6, 6), pitch: between(-1, 1) })

  it('arrives at the fixed distance with the word at the centre of the view, then reports it has stopped', () => {
    let checked = 0
    for (let i = 0; i < 200; i++) {
      const start = randomCam()
      const target = randomPoint(300)
      if (Math.hypot(target.x - start.x, target.z - start.z) < 5) continue
      const flying = flyTo(start, target, 1000, 800)
      expect(flying.flight).not.toBeNull() // really a flight, not a cut
      const during = step(flying, 1400)
      expect(during.moving).toBe(true)
      const end = step(flying, 1800)
      expect(end.moving).toBe(false)
      expect(end.camera.flight).toBeNull()
      expect(dist(end.camera, target)).toBeCloseTo(FLY_DISTANCE, 4)
      const p = project(end.camera, target.x, target.y, target.z, 1)!
      expect(p.x).toBeCloseTo(end.camera.width / 2, 3)
      expect(p.y).toBeCloseTo(end.camera.height / 2, 3)
      expect(p.depth).toBeCloseTo(FLY_DISTANCE, 4)
      checked++
    }
    expect(checked).toBeGreaterThan(150)
  })

  it('moves steadily toward the end pose, by the short way round', () => {
    let checked = 0
    for (let i = 0; i < 100; i++) {
      const start = randomCam()
      const target = randomPoint(300)
      if (Math.hypot(target.x - start.x, target.z - start.z) < 5) continue
      const flying = flyTo(start, target, 0, 1000)
      const end = step(flying, 1000).camera
      let lastPos = dist(start, end)
      let lastTurn = turnBetween(start.yaw, end.yaw)
      expect(step(flying, 0).camera).toMatchObject({ x: start.x, y: start.y, z: start.z })
      for (let t = 100; t <= 900; t += 100) {
        const c = step(flying, t).camera
        expect(dist(c, end)).toBeLessThanOrEqual(lastPos + 1e-9)
        expect(turnBetween(c.yaw, end.yaw)).toBeLessThanOrEqual(lastTurn + 1e-9)
        lastPos = dist(c, end)
        lastTurn = turnBetween(c.yaw, end.yaw)
      }
      checked++
    }
    expect(checked).toBeGreaterThan(80)
  })

  it('cuts straight to the end pose when reduced motion is set', () => {
    const start = createCamera({ x: 0, y: 0, z: 300, reducedMotion: true })
    const target = { x: 50, y: 20, z: -40 }
    const cut = flyTo(start, target, 0, 800)
    expect(cut.flight).toBeNull()
    expect(dist(cut, target)).toBeCloseTo(FLY_DISTANCE, 6)
    expect(step(cut, 5).moving).toBe(false)
  })

  it('cuts when the duration is zero, and is not moving once the player takes over', () => {
    const start = createCamera({ z: 300 })
    expect(flyTo(start, { x: 0, y: 0, z: 0 }, 0, 0).flight).toBeNull()
    const flying = flyTo(start, { x: 0, y: 0, z: 0 }, 0, 800)
    expect(step(look(flying, 0.1, 0), 100).moving).toBe(false)
    expect(step(move(flying, 1, 0, 0), 100).moving).toBe(false)
  })

  it('starts a new flight from wherever the camera is now', () => {
    const start = createCamera({ z: 300 })
    const first = step(flyTo(start, { x: 0, y: 0, z: 0 }, 0, 1000), 500).camera
    const second = flyTo(first, { x: 100, y: 0, z: 0 }, 500, 1000)
    expect(step(second, 500).camera).toMatchObject({ x: first.x, y: first.y, z: first.z })
  })
})

describe('Camera-Projects-Once: a guided move to a word at no distance turns on the spot', () => {
  it('faces the word without moving, for a zero, negative or missing distance', () => {
    for (const distance of [0, -5, NaN]) {
      const start = createCamera({ x: 3, y: 4, z: 100, yaw: 1, pitch: 0.3 })
      const target = { x: -20, y: 10, z: -50 }
      const turned = flyTo(start, target, 0, 800, distance)
      expect([turned.x, turned.y, turned.z]).toEqual([3, 4, 100])
      expect(turned.flight).toBeNull()
      const p = project(turned, target.x, target.y, target.z, 1)!
      expect(p.x).toBeCloseTo(turned.width / 2, 4)
      expect(p.y).toBeCloseTo(turned.height / 2, 4)
    }
  })
})

describe('Camera-Projects-Once: a camera is never built that cannot project', () => {
  it('uses a field of view of 50 degrees unless told otherwise', () => {
    expect(createCamera().fov).toBe(50)
    expect(DEFAULT_FOV).toBe(50)
    expect(createCamera({ fov: 70 }).fov).toBe(70)
  })

  it('replaces a near plane, field of view, size or pitch that would break projection', () => {
    const bad = (o: object) => createCamera(o as never)
    for (const near of [0, -1, NaN, Infinity]) expect(bad({ near }).near).toBe(1)
    for (const fov of [0, -10, 180, 200, NaN]) expect(bad({ fov }).fov).toBe(DEFAULT_FOV)
    for (const width of [0, -3, NaN]) expect(bad({ width }).width).toBe(800)
    for (const height of [0, -3, Infinity]) expect(bad({ height }).height).toBe(600)
    expect(bad({ pitch: 5 }).pitch).toBe(MAX_PITCH)
    expect(bad({ pitch: -5 }).pitch).toBe(-MAX_PITCH)
    // and every such camera still projects a word straight ahead to its centre
    const p = project(bad({ near: 0, fov: 0, width: 0, height: NaN, z: 10 }), 0, 0, 0, 1)!
    expect(p.x).toBeCloseTo(400, 6)
    expect(Number.isFinite(p.radius)).toBe(true)
  })

  it('keeps good values as given', () => {
    const c = createCamera({ near: 0.5, fov: 90, width: 100, height: 50, pitch: 0.4 })
    expect([c.near, c.fov, c.width, c.height, c.pitch]).toEqual([0.5, 90, 100, 50, 0.4])
  })
})

describe('Camera-Projects-Once: a guided move holds its start pose before it begins and eases in and out', () => {
  const dist3 = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

  it('shows the start pose, still moving, when asked before the flight starts', () => {
    const start = createCamera({ x: 5, y: 6, z: 300, yaw: 0.4, pitch: -0.2 })
    const flying = flyTo(start, { x: 90, y: 0, z: -40 }, 1000, 800)
    const early = step(flying, 400)
    expect(early.moving).toBe(true)
    expect(early.camera).toMatchObject({ x: 5, y: 6, z: 300, yaw: 0.4, pitch: -0.2 })
    expect(early.camera.flight).not.toBeNull()
  })

  it('covers the smoothstep share of the way at a quarter, half and three quarters of the time', () => {
    const start = createCamera({ x: 0, y: 0, z: 300 })
    const flying = flyTo(start, { x: 120, y: 60, z: -40 }, 0, 1000)
    const end = step(flying, 1000).camera
    const total = dist3(start, end)
    expect(total).toBeGreaterThan(100)
    const share = (t: number) => dist3(start, step(flying, t).camera) / total
    expect(share(250)).toBeCloseTo(0.15625, 6)
    expect(share(500)).toBeCloseTo(0.5, 6)
    expect(share(750)).toBeCloseTo(0.84375, 6)
  })
})

describe('Camera-Projects-Once: looking at a word straight above or below stops at the pitch limit', () => {
  it('keeps the yaw and clamps the pitch', () => {
    const cam = createCamera({ x: 1, y: 2, z: 3, yaw: 0.7, pitch: 0.1 })
    const up = lookAt(cam, { x: 1, y: 50, z: 3 })
    const down = lookAt(cam, { x: 1, y: -50, z: 3 })
    expect([up.pitch, up.yaw]).toEqual([MAX_PITCH, 0.7])
    expect([down.pitch, down.yaw]).toEqual([-MAX_PITCH, 0.7])
  })
})

describe('Camera-Projects-Once: a line with one end behind the viewer is cut at the near plane, and one with both ends behind is not drawn', () => {
  const forwardOf = (c: { yaw: number; pitch: number }) => [Math.cos(c.pitch) * Math.sin(c.yaw), Math.sin(c.pitch), -Math.cos(c.pitch) * Math.cos(c.yaw)]
  const depthOf = (c: ReturnType<typeof createCamera>, p: { x: number; y: number; z: number }) => {
    const f = forwardOf(c)
    return (p.x - c.x) * f[0] + (p.y - c.y) * f[1] + (p.z - c.z) * f[2]
  }

  it('keeps the front end, moves the back end to the near plane, and drops a line wholly behind', () => {
    let cut = 0
    let whole = 0
    let gone = 0
    for (let i = 0; i < 3000; i++) {
      const cam = createCamera({ ...randomPoint(100), yaw: between(-6, 6), pitch: between(-1.2, 1.2), near: between(0.5, 5), width: 700, height: 500 })
      const a = randomPoint(300)
      const b = randomPoint(300)
      const [da, db] = [depthOf(cam, a), depthOf(cam, b)]
      const out: Segment = { x1: 0, y1: 0, x2: 0, y2: 0 }
      const drawn = segmentProjector(cam)(a.x, a.y, a.z, b.x, b.y, b.z, out)
      if (da < cam.near && db < cam.near) {
        expect(drawn).toBe(false)
        gone++
        continue
      }
      expect(drawn).toBe(true)
      // The oracle cuts the line where its depth equals the near plane, then projects that point.
      const loose = { ...cam, near: cam.near - 1e-6 }
      const at = (from: typeof a, to: typeof b, df: number, dt: number) => {
        const t = (cam.near - df) / (dt - df)
        return { x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y), z: from.z + t * (to.z - from.z) }
      }
      const startPt = da >= cam.near ? a : at(a, b, da, db)
      const endPt = db >= cam.near ? b : at(b, a, db, da)
      const p1 = project(loose, startPt.x, startPt.y, startPt.z, 1)!
      const p2 = project(loose, endPt.x, endPt.y, endPt.z, 1)!
      expect(out.x1).toBeCloseTo(p1.x, 3)
      expect(out.y1).toBeCloseTo(p1.y, 3)
      expect(out.x2).toBeCloseTo(p2.x, 3)
      expect(out.y2).toBeCloseTo(p2.y, 3)
      if (da >= cam.near && db >= cam.near) whole++
      else cut++
    }
    expect(cut).toBeGreaterThan(300)
    expect(whole).toBeGreaterThan(300)
    expect(gone).toBeGreaterThan(300)
  })
})

describe('Camera-Projects-Once: a line with an end that is not a finite place is never drawn', () => {
  it('returns false and leaves the output alone for a NaN or infinite end, whatever the other end is', () => {
    const cam = createCamera({ x: 0, y: 0, z: 100, width: 800, height: 600 })
    const ahead = { x: 5, y: 5, z: 0 }
    const out: Segment = { x1: -7, y1: -7, x2: -7, y2: -7 }
    const cut = segmentProjector(cam)
    // Premise: the same line with a finite far end is drawn.
    expect(cut(ahead.x, ahead.y, ahead.z, 0, 0, 500, { x1: 0, y1: 0, x2: 0, y2: 0 })).toBe(true)
    for (const bad of [NaN, Infinity, -Infinity]) {
      for (const [bx, by, bz] of [[bad, 0, 0], [0, bad, 0], [0, 0, bad]]) {
        expect(cut(ahead.x, ahead.y, ahead.z, bx, by, bz, out)).toBe(false)
        expect(cut(bx, by, bz, ahead.x, ahead.y, ahead.z, out)).toBe(false)
      }
    }
    expect(out).toEqual({ x1: -7, y1: -7, x2: -7, y2: -7 })
  })
})

describe('Camera-Projects-Once: a word that is not at a finite place is never drawn', () => {
  it('gives null for a NaN or infinite position, even one that is infinitely far ahead', () => {
    const cam = createCamera({ z: 100 })
    expect(project(cam, 0, 0, 0, 1)).not.toBeNull() // premise: a finite word ahead is drawn
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(project(cam, bad, 0, 0, 1)).toBeNull()
      expect(project(cam, 0, bad, 0, 1)).toBeNull()
      expect(project(cam, 0, 0, bad, 1)).toBeNull()
    }
  })
})

describe('Camera-Projects-Once: a camera is never built at a place or facing that is not a number', () => {
  it('falls back to the default for a position, yaw or pitch that is NaN or infinite', () => {
    const bad = (o: object) => createCamera(o as never)
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(bad({ x: v }).x).toBe(0)
      expect(bad({ y: v }).y).toBe(0)
      expect(bad({ z: v }).z).toBe(150)
      expect(bad({ yaw: v }).yaw).toBe(0)
      expect(bad({ pitch: v }).pitch).toBe(0)
    }
    expect(bad({ x: 7, y: -2, z: 9, yaw: 1.5, pitch: 0.2 })).toMatchObject({ x: 7, y: -2, z: 9, yaw: 1.5, pitch: 0.2 })
  })
})

// Rule: a ball of words fitted by fitDistance sits inside the view, clear of
// the padding, on the view's narrower side.
describe('fitDistance', () => {
  it('puts the edge of the ball the padding inside the narrower side of the view', () => {
    for (const [width, height] of [[1200, 800], [390, 844]]) {
      const cam = createCamera({ x: 0, y: 0, z: 0, width, height })
      const d = fitDistance(cam, 50, 30)
      // The ball sits ahead of the camera; its edge across the view is 50 to the right.
      const edge = project(cam, 50, 0, -d, 0)!
      const centre = project(cam, 0, 0, -d, 0)!
      expect(edge.x - centre.x).toBeCloseTo(Math.min(width, height) / 2 - 30, 6)
    }
  })

  it('never comes nearer than a guided move does, so a lone word is not flown into', () => {
    expect(fitDistance(createCamera(), 0, 0)).toBe(FLY_DISTANCE)
    expect(fitDistance(createCamera(), Number.NaN, 0)).toBe(FLY_DISTANCE)
  })

  it('keeps a quarter of the half view when the padding would eat it all', () => {
    const cam = createCamera({ width: 200, height: 200 })
    const d = fitDistance(cam, 100, 500)
    const focal = 100 / Math.tan((cam.fov * Math.PI) / 360)
    expect(d).toBeCloseTo((100 * focal) / 25, 6)
  })
})
