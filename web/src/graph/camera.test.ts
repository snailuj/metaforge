import { describe, it, expect } from 'vitest'
import { mulberry32 } from '@/lib/random'
import { createCamera, segmentProjector, type Segment, type Camera, type Vec3, DEFAULT_FOV, flyTo, look, lookAt, move, orbit, project, resize, step, FLY_DISTANCE, MAX_PITCH, fitDistance, glideTo, setCover } from './camera'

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
  it('keeps every point of the ball inside the padding on the narrower side, and its outline touches it', () => {
    const rand = mulberry32(0xf17)
    for (const [width, height] of [[1200, 800], [390, 844]]) {
      const cam = createCamera({ x: 0, y: 0, z: 0, width, height })
      const d = fitDistance(cam, 50, 30)
      const room = Math.min(width, height) / 2 - 30
      const centre = project(cam, 0, 0, -d, 0)!
      let widest = 0
      // Points all over the ball's surface: the near side looms larger than the middle slice.
      for (let k = 0; k < 4000; k++) {
        const u = rand() * 2 - 1, a = rand() * Math.PI * 2, s = Math.sqrt(1 - u * u)
        const p = project(cam, 50 * s * Math.cos(a), 50 * s * Math.sin(a), -d + 50 * u, 0)!
        widest = Math.max(widest, Math.hypot(p.x - centre.x, p.y - centre.y))
      }
      expect(widest).toBeLessThanOrEqual(room + 1e-6)
      expect(widest).toBeGreaterThan(room - 2)
      // The middle slice alone sits a little inside: fitting only that would let the near side past the padding.
      expect(project(cam, 50, 0, -d, 0)!.x - centre.x).toBeLessThan(room)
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
    expect(d).toBeCloseTo((100 * Math.hypot(25, focal)) / 25, 6)
  })
})

// Independent of orbit's own maths: where the camera stands from the pivot, and
// which way it faces along the ground.
const offset = (cam: Camera, pivot: Vec3) => ({ x: cam.x - pivot.x, y: cam.y - pivot.y, z: cam.z - pivot.z })
const distance = (cam: Camera, pivot: Vec3) => Math.hypot(cam.x - pivot.x, cam.y - pivot.y, cam.z - pivot.z)
/** Positive while the camera stands behind the pivot, measured along the way it faces on the ground. */
const behind = (cam: Camera, pivot: Vec3) => {
  const v = offset(cam, pivot)
  return -(v.x * Math.sin(cam.yaw) - v.z * Math.cos(cam.yaw))
}

describe('Orbit-Keeps-The-Pivot: an orbit keeps the pivot word at the same screen point and the same distance from the camera', () => {
  const r = mulberry32(0x0b17)
  const within = (lo: number, hi: number) => lo + (hi - lo) * r()
  const point = (spread: number) => ({ x: within(-spread, spread), y: within(-spread, spread), z: within(-spread, spread) })
  const randomCam = () => createCamera({ ...point(200), yaw: within(-6, 6), pitch: within(-1.4, 1.4), width: within(300, 1400), height: within(300, 1000) })

  it('holds the pivot still on screen and at its distance, over many random cameras, pivots and drags', () => {
    let compared = 0
    let clamped = 0
    for (let i = 0; i < 2000; i++) {
      let cam = randomCam()
      // A pivot somewhere in view, not always at the centre.
      const ahead = within(5, 300)
      const aim = look(cam, within(-0.4, 0.4), within(-0.3, 0.3))
      const fx = Math.cos(aim.pitch) * Math.sin(aim.yaw), fy = Math.sin(aim.pitch), fz = -Math.cos(aim.pitch) * Math.cos(aim.yaw)
      const p = { x: cam.x + fx * ahead, y: cam.y + fy * ahead, z: cam.z + fz * ahead }
      const before = project(cam, p.x, p.y, p.z, 1)
      if (!before) continue
      const d0 = distance(cam, p)
      for (let k = 0; k < 5; k++) {
        const dPitch = within(-2, 2)
        const next = orbit(cam, p, within(-3, 3), dPitch)
        if (Math.abs(next.pitch - cam.pitch - dPitch) > 1e-9) clamped++
        cam = next
        const after = project(cam, p.x, p.y, p.z, 1)!
        expect(after).not.toBeNull()
        expect(after.x).toBeCloseTo(before.x, 6)
        expect(after.y).toBeCloseTo(before.y, 6)
        expect(after.depth).toBeCloseTo(before.depth, 6)
        expect(distance(cam, p)).toBeCloseTo(d0, 6)
        compared++
      }
    }
    expect(compared).toBeGreaterThan(5000)
    // The limit cut many of the tilts short, and the pivot held there too.
    expect(clamped).toBeGreaterThan(1000)
  })

  it('a turn alone swings the camera round the world\'s up axis through the pivot, and turns its facing by the same angle', () => {
    let turned = 0
    for (let i = 0; i < 500; i++) {
      const cam = randomCam()
      const p = point(300)
      const dYaw = within(-3, 3)
      const next = orbit(cam, p, dYaw, 0)
      const a = offset(cam, p)
      const b = offset(next, p)
      expect(b.y).toBeCloseTo(a.y, 6)
      expect(Math.hypot(b.x, b.z)).toBeCloseTo(Math.hypot(a.x, a.z), 6)
      expect(next.yaw).toBeCloseTo(cam.yaw + dYaw, 12)
      expect(next.pitch).toBe(cam.pitch)
      // The bearing from the pivot to the camera turned by the same angle as the facing.
      const swing = Math.atan2(Math.sin(Math.atan2(b.x, -b.z) - Math.atan2(a.x, -a.z) - dYaw), Math.cos(Math.atan2(b.x, -b.z) - Math.atan2(a.x, -a.z) - dYaw))
      if (Math.hypot(a.x, a.z) > 1) {
        expect(swing).toBeCloseTo(0, 6)
        turned++
      }
    }
    expect(turned).toBeGreaterThan(400)
  })

  it('a tilt alone with the pivot straight ahead changes the pitch by the tilt and raises or lowers the camera the opposite way', () => {
    let tilted = 0
    for (let i = 0; i < 500; i++) {
      const p = point(200)
      const cam = lookAt(createCamera({ ...point(200), yaw: within(-6, 6) }), p)
      if (Math.abs(cam.pitch) > 1) continue
      const dPitch = within(-0.4, 0.4)
      const next = orbit(cam, p, 0, dPitch)
      expect(next.pitch).toBeCloseTo(cam.pitch + dPitch, 12)
      expect(next.yaw).toBe(cam.yaw)
      // Looking up at the pivot means standing below it.
      const v = offset(next, p)
      expect(Math.asin(v.y / Math.hypot(v.x, v.y, v.z))).toBeCloseTo(-next.pitch, 6)
      tilted++
    }
    expect(tilted).toBeGreaterThan(300)
  })

  it('turns the graph with the drag: a positive turn moves a word nearer than the pivot to the right and one beyond it to the left', () => {
    for (let i = 0; i < 300; i++) {
      const p = point(200)
      const cam = lookAt(createCamera({ ...point(200), yaw: within(-6, 6), width: 800, height: 600 }), p)
      const d = distance(cam, p)
      if (d < 20 || Math.abs(cam.pitch) > 1.2) continue
      const f = { x: (p.x - cam.x) / d, y: (p.y - cam.y) / d, z: (p.z - cam.z) / d }
      const near = { x: cam.x + f.x * d * 0.5, y: cam.y + f.y * d * 0.5, z: cam.z + f.z * d * 0.5 }
      const far = { x: cam.x + f.x * d * 1.5, y: cam.y + f.y * d * 1.5, z: cam.z + f.z * d * 1.5 }
      const next = orbit(cam, p, 0.1, 0)
      expect(project(next, near.x, near.y, near.z, 0)!.x).toBeGreaterThan(400 + 1)
      expect(project(next, far.x, far.y, far.z, 0)!.x).toBeLessThan(400 - 1)
    }
  })

  it('from straight over the pivot, and from inside the margin, tilts back out but never over the top, whatever the tilt', () => {
    const margin = Math.PI / 2 - MAX_PITCH // ORBIT_MARGIN
    const p = { x: 0, y: 0, z: 0 }
    const holds = (from: Camera, to: Camera) => {
      const [a, b] = [project(from, 0, 0, 0, 1)!, project(to, 0, 0, 0, 1)!]
      expect(a).not.toBeNull()
      expect(b).not.toBeNull()
      expect([b.x, b.y, b.depth].map(v => v.toFixed(6))).toEqual([a.x, a.y, a.depth].map(v => v.toFixed(6)))
      expect(distance(to, p)).toBeCloseTo(distance(from, p), 6)
      expect(Math.abs(to.pitch)).toBeLessThanOrEqual(MAX_PITCH + 1e-12)
    }
    // Straight over the pivot, looking as far down as the limit allows.
    const over = createCamera({ x: 0, y: 100, z: 0, yaw: 0, pitch: -MAX_PITCH, width: 800, height: 600 })
    expect(behind(over, p)).toBeCloseTo(0, 9)
    const back = orbit(over, p, 0, 0.5)
    holds(over, back)
    expect(back.pitch).toBeCloseTo(-MAX_PITCH + 0.5, 12) // tilts back out in full
    expect(behind(back, p)).toBeGreaterThan(0)
    const further = orbit(over, p, 0, -0.5)
    holds(over, further)
    expect(further.pitch).toBe(over.pitch) // already at the vertical: no further
    // Inside the margin: half a margin short of straight over, looking nearly straight down.
    const elevation = Math.PI / 2 - margin / 2 // above the ground, measured from the facing side
    const pitch = -MAX_PITCH + 0.002
    const turn = elevation + pitch // the pivot's angle below the facing, seen from the camera
    const d = 100
    const inside = createCamera({ x: 0, y: d * Math.sin(elevation), z: d * Math.cos(elevation), yaw: 0, pitch, width: 800, height: 600 })
    expect(Math.abs(turn)).toBeLessThan(0.1)
    expect(behind(inside, p)).toBeGreaterThan(0)
    const huge = Math.PI - 2 * margin + 0.25
    const out = orbit(inside, p, 0, huge)
    holds(inside, out)
    expect(out.pitch).toBeCloseTo(MAX_PITCH, 12) // the pitch limit stops it, short of the far side's margin
    expect(behind(out, p)).toBeGreaterThan(0)
    const over2 = orbit(inside, p, 0, -huge)
    holds(inside, over2)
    expect(over2.pitch).toBe(inside.pitch) // further would carry it over the top
    expect(behind(over2, p)).toBeGreaterThan(0)
  })

  it('takes over from a guided move, and does not change the camera it was given', () => {
    const cam = flyTo(createCamera(), { x: 50, y: 0, z: 0 }, 0, 900)
    expect(cam.flight).not.toBeNull()
    const copy = structuredClone(cam)
    const next = orbit(cam, { x: 0, y: 0, z: 0 }, 0.2, 0.1)
    expect(next.flight).toBeNull()
    expect(cam).toEqual(copy)
  })

  it('changes nothing when the pivot or the drag is not a number', () => {
    const cam = createCamera()
    for (const [pivot, dYaw, dPitch] of [
      [{ x: Number.NaN, y: 0, z: 0 }, 0.1, 0.1],
      [{ x: 0, y: Infinity, z: 0 }, 0.1, 0.1],
      [{ x: 0, y: 0, z: 0 }, Number.NaN, 0.1],
      [{ x: 0, y: 0, z: 0 }, 0.1, -Infinity],
    ] as const) {
      expect(orbit(cam, pivot, dYaw, dPitch)).toBe(cam)
    }
  })
})

describe('Orbit-Stops-Over-The-Pivot: a tilt never takes the camera over the top or bottom of the pivot, and stops at the limit', () => {
  const r = mulberry32(0x7117)
  const within = (lo: number, hi: number) => lo + (hi - lo) * r()
  const point = (spread: number) => ({ x: within(-spread, spread), y: within(-spread, spread), z: within(-spread, spread) })

  it('keeps the camera on the same side of the pivot and inside the pitch limit, through many large random drags', () => {
    let atLimit = 0
    let steps = 0
    for (let i = 0; i < 1000; i++) {
      // Pivots anywhere, behind the camera included, off-centre and not.
      const p = point(200)
      let cam = createCamera({ ...point(200), yaw: within(-6, 6), pitch: within(-1.4, 1.4) })
      const side = Math.sign(behind(cam, p))
      if (Math.abs(behind(cam, p)) < 1e-3) continue
      for (let k = 0; k < 8; k++) {
        const before = cam
        cam = orbit(cam, p, within(-1, 1), within(-3, 3))
        expect(Math.sign(behind(cam, p))).toBe(side)
        expect(Math.abs(cam.pitch)).toBeLessThanOrEqual(MAX_PITCH + 1e-12)
        if (Math.abs(cam.pitch - before.pitch) < 1e-12 || Math.abs(cam.pitch) > MAX_PITCH - 1e-9) atLimit++
        steps++
      }
    }
    expect(steps).toBeGreaterThan(7000)
    expect(atLimit).toBeGreaterThan(500)
  })

  it('stops a tilt toward the limit at the limit, takes only the part that fits, and lets a tilt back move away', () => {
    const p = { x: 0, y: 0, z: 0 }
    const start = lookAt(createCamera({ x: 0, y: 0, z: 100 }), p)
    // Looking down from above, as far as the limit allows: a 2 radian tilt has only MAX_PITCH to give.
    const top = orbit(start, p, 0, -2)
    expect(top.pitch).toBeCloseTo(-MAX_PITCH, 12)
    expect(top.y).toBeGreaterThan(99)
    const stuck = orbit(top, p, 0, -0.5)
    for (const k of ['x', 'y', 'z', 'yaw', 'pitch'] as const) expect(stuck[k]).toBeCloseTo(top[k], 9)
    const back = orbit(top, p, 0, 0.5)
    expect(back.pitch).toBeCloseTo(-MAX_PITCH + 0.5, 12)
  })

  it('with the pivot below the centre of the view, stops over the pivot before the pitch limit', () => {
    const p = { x: 0, y: 0, z: 0 }
    // The pivot sits 0.3 radians below the centre of the view.
    const start = look(lookAt(createCamera({ x: 0, y: 0, z: 100 }), p), 0, 0.3)
    const top = orbit(start, p, 0, -3)
    // Straight over the pivot, less the margin, and not yet at the pitch limit.
    const v = offset(top, p)
    expect(Math.asin(v.y / Math.hypot(v.x, v.y, v.z))).toBeCloseTo(MAX_PITCH, 9)
    expect(top.pitch).toBeGreaterThan(-MAX_PITCH + 0.2)
    expect(behind(top, p)).toBeGreaterThan(0)
  })
})

describe('glideTo: a damped move that can be re-aimed', () => {
  const run = (cam: Camera, from: number, ms: number, each = 16) => {
    let c = cam
    const seen: Camera[] = []
    let moving = true
    for (let t = from; t <= from + ms && moving; t += each) {
      const r = step(c, t)
      c = r.camera
      moving = r.moving
      seen.push(c)
    }
    return { camera: c, seen, moving }
  }
  const forward = (c: Camera) => ({ x: Math.cos(c.pitch) * Math.sin(c.yaw), y: Math.sin(c.pitch), z: -Math.cos(c.pitch) * Math.cos(c.yaw) })

  it('starts where the camera is and ends the distance back from the point, facing it', () => {
    const cam = createCamera({ x: 30, y: 10, z: 200, yaw: 0.2, pitch: 0.1 })
    const target = { x: 5, y: -4, z: 12 }
    const started = glideTo(cam, target, 80, 0, { turn: 0.5 })
    const first = step(started, 0).camera
    expect(first.x).toBeCloseTo(cam.x, 6)
    expect(first.y).toBeCloseTo(cam.y, 6)
    expect(first.z).toBeCloseTo(cam.z, 6)
    const end = run(started, 0, 10000)
    expect(end.moving).toBe(false)
    expect(end.camera.glide).toBeNull()
    expect(end.camera.yaw).toBeCloseTo(0.7, 6)
    const f = forward(end.camera)
    expect(end.camera.x + f.x * 80).toBeCloseTo(target.x, 6)
    expect(end.camera.y + f.y * 80).toBeCloseTo(target.y, 6)
    expect(end.camera.z + f.z * 80).toBeCloseTo(target.z, 6)
  })

  it('never jumps: no frame moves the camera farther than the one before it could have', () => {
    const cam = createCamera({ z: 300 })
    const { seen } = run(glideTo(cam, { x: 40, y: 0, z: 0 }, 60, 0, { turn: 0.6 }), 0, 10000)
    let last = cam as Camera
    let lastStep = 0
    for (const c of seen) {
      const moved = Math.hypot(c.x - last.x, c.y - last.y, c.z - last.z)
      // Speed builds and fades gradually: a step is never more than a little longer than the last.
      expect(moved).toBeLessThan(lastStep + 2)
      lastStep = moved
      last = c
    }
  })

  it('re-aimed mid-move, keeps its place and speed and arrives at the new goal', () => {
    const cam = createCamera({ z: 300 })
    let c = glideTo(cam, { x: 0, y: 0, z: 0 }, 60, 0, { turn: 0.4 })
    for (let t = 0; t <= 480; t += 16) c = step(c, t).camera
    const before = c
    const re = glideTo(c, { x: 50, y: 20, z: 0 }, 120, 480)
    expect(re.x).toBe(before.x)
    expect(re.glide!.speed).toEqual(before.glide!.speed)
    expect(re.glide!.goal.yaw).toBeCloseTo(0.4, 9)
    const end = run(re, 496, 10000).camera
    const f = forward(end)
    expect(end.x + f.x * 120).toBeCloseTo(50, 5)
    expect(end.y + f.y * 120).toBeCloseTo(20, 5)
  })

  it('reduced motion cuts to the goal', () => {
    const cam = createCamera({ z: 300, reducedMotion: true })
    const c = glideTo(cam, { x: 0, y: 0, z: 0 }, 60, 0, { turn: 0.4 })
    expect(c.glide).toBeNull()
    expect(c.z).toBeCloseTo(60 * Math.cos(0.4), 9)
    expect(step(c, 0).moving).toBe(false)
  })

  it('a turn, look or move by the player takes over', () => {
    const g = glideTo(createCamera(), { x: 0, y: 0, z: 0 }, 60, 0, { turn: 0.4 })
    expect(look(g, 0.1, 0).glide).toBeNull()
    expect(move(g, 1, 0, 0).glide).toBeNull()
    expect(orbit(g, { x: 0, y: 0, z: 0 }, 0.1, 0).glide).toBeNull()
  })

  it('a point or distance that is not usable leaves the camera alone', () => {
    const cam = createCamera()
    expect(glideTo(cam, { x: NaN, y: 0, z: 0 }, 60, 0)).toBe(cam)
    expect(glideTo(cam, { x: 0, y: 0, z: 0 }, 0, 0)).toBe(cam)
    expect(glideTo(cam, { x: 0, y: 0, z: 0 }, Infinity, 0)).toBe(cam)
  })

  it('a tab that slept wakes without a leap', () => {
    const g = glideTo(createCamera({ z: 300 }), { x: 0, y: 0, z: 0 }, 60, 0)
    const a = step(g, 16).camera
    const b = step(a, 60000).camera
    expect(Math.abs(b.z - a.z)).toBeLessThan(40)
    expect(b.glide).not.toBeNull()
  })
})

describe('setCover: panels over the top and bottom of the view', () => {
  it('a point straight ahead lands in the middle of what is left uncovered, and lines agree', () => {
    const cam = setCover(createCamera({ z: 100, width: 400, height: 800 }), 100, 300)
    const p = project(cam, 0, 0, 0, 1)!
    expect(p.x).toBe(200)
    expect(p.y).toBe((100 + 800 - 300) / 2)
    const seg: Segment = { x1: 0, y1: 0, x2: 0, y2: 0 }
    segmentProjector(cam)(0, 0, 0, 10, 0, 0, seg)
    expect(seg.y1).toBe(p.y)
    // The size of things does not change: only where the centre is.
    expect(p.radius).toBe(project(createCamera({ z: 100, width: 400, height: 800 }), 0, 0, 0, 1)!.radius)
  })

  it('fitDistance fits the ball into what is left, so every point of it is clear of both covers', () => {
    const rand = mulberry32(0xc0)
    const cam = setCover(createCamera({ x: 0, y: 0, z: 0, width: 400, height: 800 }), 100, 300)
    const d = fitDistance(cam, 50, 20)
    expect(d).toBeGreaterThan(fitDistance(createCamera({ x: 0, y: 0, z: 0, width: 800, height: 800 }), 50, 20))
    for (let k = 0; k < 3000; k++) {
      const u = rand() * 2 - 1, a = rand() * Math.PI * 2, s = Math.sqrt(1 - u * u)
      const p = project(cam, 50 * s * Math.cos(a), 50 * s * Math.sin(a), -d + 50 * u, 0)!
      expect(p.y).toBeGreaterThanOrEqual(100 + 20 - 1e-6)
      expect(p.y).toBeLessThanOrEqual(800 - 300 - 20 + 1e-6)
      expect(p.x).toBeGreaterThanOrEqual(0)
      expect(p.x).toBeLessThanOrEqual(400)
    }
  })

  it('no cover is the plain view; a cover that is not a usable number counts as none; an unchanged cover returns the same camera', () => {
    const cam = createCamera({ z: 100 })
    expect(project(cam, 0, 0, 0, 1)!.y).toBe(300)
    expect(setCover(cam, NaN, -5)).toBe(cam)
    const covered = setCover(cam, 10, 20)
    expect(setCover(covered, 10, 20)).toBe(covered)
  })
})
