// A first-person perspective camera as plain data and pure functions. Nothing
// here knows about the graph, the canvas or input. frame.ts projects every word
// once per frame through `projector`, so no layer can disagree about where a
// word is.
//
// Conventions: yaw 0, pitch 0 looks down -z (the way the old renderer's camera
// looked at the graph). Positive yaw turns right, positive pitch looks up.
// There is no roll. Angles are radians, the field of view is degrees (vertical).

export interface Vec3 {
  x: number
  y: number
  z: number
}

/** A guided move in progress, from one pose to another. */
export interface Flight {
  from: Pose
  to: Pose
  start: number
  duration: number
}

export interface Pose extends Vec3 {
  yaw: number
  pitch: number
}

/** The six numbers a glide eases: the point looked at, how far back the camera stands (as a logarithm, so near and far ease alike), and its facing. */
export interface GlideState {
  x: number
  y: number
  z: number
  logDistance: number
  yaw: number
  pitch: number
}

/**
 * A damped guided move: the camera looks at a point from a distance and a
 * direction, and each of those eases toward a goal on a critically damped
 * spring. The goal may move while the glide runs (`glideTo` again), and the
 * camera bends toward the new goal without a jolt, since it keeps its speed.
 */
export interface Glide {
  goal: GlideState
  at: GlideState
  /** Per second. */
  speed: GlideState
  /** When `at` was last advanced, on the clock `step` is given. */
  last: number
  /** Roughly a quarter of the time the glide takes to arrive, ms. */
  smoothMs: number
}

export interface Camera extends Pose {
  /** Vertical field of view, degrees. */
  fov: number
  near: number
  /** Viewport in CSS pixels. */
  width: number
  height: number
  /**
   * CSS pixels of the viewport's top and bottom that other panels cover (a
   * phone's search bar and bottom sheet). The view's centre, where a point
   * straight ahead lands, is the middle of what is left, and `fitDistance`
   * fits into what is left.
   */
  coverTop: number
  coverBottom: number
  /** A guided move cuts to its end pose instead of flying. */
  reducedMotion: boolean
  flight: Flight | null
  /** A damped move in progress. Never set together with `flight`. */
  glide: Glide | null
}

export interface Projected {
  /** CSS pixels from the viewport's top left. */
  x: number
  y: number
  /** Distance along the view direction. */
  depth: number
  /** CSS pixels, after perspective. */
  radius: number
}

export interface CameraOptions extends Partial<Pose> {
  fov?: number
  near?: number
  width?: number
  height?: number
  coverTop?: number
  coverBottom?: number
  reducedMotion?: boolean
}

export const DEFAULT_FOV = 50

/** Just inside straight up and down, where yaw and pitch stop being independent. */
export const MAX_PITCH = Math.PI / 2 - 0.01

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

const finite = (v: number | undefined, fallback: number) => (v !== undefined && Number.isFinite(v) ? v : fallback)

const positive = (v: number | undefined, fallback: number) => (v !== undefined && v > 0 && Number.isFinite(v) ? v : fallback)

/** A camera with the same guards `resize` applies: a position, facing, near plane, field of view or size that is not usable falls back to the default. */
export function createCamera(options: CameraOptions = {}): Camera {
  const fov = options.fov !== undefined && options.fov > 0 && options.fov < 180 ? options.fov : DEFAULT_FOV
  return {
    x: finite(options.x, 0),
    y: finite(options.y, 0),
    z: finite(options.z, 150),
    yaw: finite(options.yaw, 0),
    pitch: clamp(finite(options.pitch, 0), -MAX_PITCH, MAX_PITCH),
    fov,
    near: positive(options.near, 1),
    width: positive(options.width, 800),
    height: positive(options.height, 600),
    coverTop: positive(options.coverTop, 0),
    coverBottom: positive(options.coverBottom, 0),
    reducedMotion: options.reducedMotion ?? false,
    flight: null,
    glide: null,
  }
}

/** The camera's axes and focal length, worked out once per frame. */
function viewOf(cam: Camera) {
  const cy = Math.cos(cam.yaw)
  const sy = Math.sin(cam.yaw)
  const cp = Math.cos(cam.pitch)
  const sp = Math.sin(cam.pitch)
  return {
    fx: cp * sy, fy: sp, fz: -cp * cy,
    rx: cy, rz: sy,
    ux: -sp * sy, uy: cp, uz: sp * cy,
    focal: cam.height / 2 / Math.tan((cam.fov * Math.PI) / 360),
    // The middle of the part of the view nothing covers.
    cy: (cam.coverTop + cam.height - cam.coverBottom) / 2,
  }
}

/**
 * Turns the world into screen space for one camera state. Build it once per
 * frame, then call it per word: no allocation beyond what the caller passes as
 * `out`. Returns false, leaving `out` untouched, when the point is nearer than
 * the near plane (behind the viewer included).
 */
export function projector(cam: Camera): (x: number, y: number, z: number, worldRadius: number, out: Projected) => boolean {
  const { fx, fy, fz, rx, rz, ux, uy, uz, focal, cy: midY } = viewOf(cam)
  const { x: px, y: py, z: pz, near, width } = cam
  return (x, y, z, worldRadius, out) => {
    const dx = x - px, dy = y - py, dz = z - pz
    const depth = dx * fx + dy * fy + dz * fz
    // An infinite depth is a word infinitely far ahead: k would be 0 and 0 * Infinity is NaN.
    if (!(depth >= near && depth < Infinity)) return false
    const k = focal / depth
    out.x = width / 2 + (dx * rx + dz * rz) * k
    out.y = midY - (dx * ux + dy * uy + dz * uz) * k
    out.depth = depth
    out.radius = worldRadius * k
    return true
  }
}

/** A line's two ends in CSS pixels, already cut at the near plane. */
export interface Segment {
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * Like `projector`, for a line. An end behind the near plane is replaced by the
 * point where the line crosses the plane, as a GPU clips it, so a line to a word
 * the camera has flown past still reaches the edge of the view. Returns false,
 * leaving `out` untouched, only when both ends are behind.
 */
export function segmentProjector(cam: Camera): (ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: Segment) => boolean {
  const { fx, fy, fz, rx, rz, ux, uy, uz, focal, cy: midY } = viewOf(cam)
  const { x: px, y: py, z: pz, near, width } = cam
  return (ax, ay, az, bx, by, bz, out) => {
    let adx = ax - px, ady = ay - py, adz = az - pz
    let bdx = bx - px, bdy = by - py, bdz = bz - pz
    let da = adx * fx + ady * fy + adz * fz
    let db = bdx * fx + bdy * fy + bdz * fz
    // A NaN or infinite end would take the "behind" branch and put NaN into the line.
    if (!Number.isFinite(da) || !Number.isFinite(db)) return false
    if (!(da >= near) && !(db >= near)) return false
    if (!(da >= near)) {
      const t = (near - da) / (db - da)
      adx += t * (bdx - adx); ady += t * (bdy - ady); adz += t * (bdz - adz)
      da = near
    } else if (!(db >= near)) {
      const t = (near - db) / (da - db)
      bdx += t * (adx - bdx); bdy += t * (ady - bdy); bdz += t * (adz - bdz)
      db = near
    }
    const ka = focal / da
    const kb = focal / db
    out.x1 = width / 2 + (adx * rx + adz * rz) * ka
    out.y1 = midY - (adx * ux + ady * uy + adz * uz) * ka
    out.x2 = width / 2 + (bdx * rx + bdz * rz) * kb
    out.y2 = midY - (bdx * ux + bdy * uy + bdz * uz) * kb
    return true
  }
}

/** One word's screen position, or null when it is behind the near plane. */
export function project(cam: Camera, x: number, y: number, z: number, worldRadius: number): Projected | null {
  const out: Projected = { x: 0, y: 0, depth: 0, radius: 0 }
  return projector(cam)(x, y, z, worldRadius, out) ? out : null
}

/** Turn by the given angles. A turn by the player takes over from any guided move. */
export function look(cam: Camera, dYaw: number, dPitch: number): Camera {
  return { ...cam, yaw: cam.yaw + dYaw, pitch: clamp(cam.pitch + dPitch, -MAX_PITCH, MAX_PITCH), flight: null, glide: null }
}

/** How close to straight over or under the pivot an orbit may take the camera: as close as the camera may look straight up or down. */
const ORBIT_MARGIN = Math.PI / 2 - MAX_PITCH

/**
 * How much of a tilt fits. `b` and `c` are the camera's offset from the pivot
 * along its own forward and up axes, which a tilt keeps. That offset's angle above
 * the ground, in the plane the tilt turns, grows by the tilt; once it is vertical
 * the camera is over the top (or under the bottom) of the pivot. A camera already
 * inside the margin may still tilt back out.
 */
function tiltThatFits(pitch: number, b: number, c: number, dPitch: number): number {
  const angle = pitch + Math.atan2(c, b)
  const vertical = Math.floor((angle - Math.PI / 2) / Math.PI) * Math.PI + Math.PI / 2
  const lo = Math.max(-MAX_PITCH - pitch, vertical + ORBIT_MARGIN - angle)
  const hi = Math.min(MAX_PITCH - pitch, vertical + Math.PI - ORBIT_MARGIN - angle)
  return clamp(dPitch, Math.min(0, lo), Math.max(0, hi))
}

/**
 * Swing round `pivot`, as an orbit control does: turn by `dYaw` about the world's
 * up axis through the pivot, then tilt by `dPitch` about the camera's right axis
 * through it. Position and facing turn together, so the pivot keeps its place on
 * screen and its distance. A tilt stops short of carrying the camera over the
 * top or bottom of the pivot, and at the pitch limit; only the part that fits is
 * applied. Takes over from a guided move.
 */
export function orbit(cam: Camera, pivot: Vec3, dYaw: number, dPitch: number): Camera {
  if (![pivot.x, pivot.y, pivot.z, dYaw, dPitch].every(Number.isFinite)) return cam
  const before = viewOf(cam)
  const dx = cam.x - pivot.x, dy = cam.y - pivot.y, dz = cam.z - pivot.z
  // The camera's place in its own axes: the turn keeps it, and rebuilds it on the turned axes.
  const a = dx * before.rx + dz * before.rz
  const b = dx * before.fx + dy * before.fy + dz * before.fz
  const c = dx * before.ux + dy * before.uy + dz * before.uz
  const yaw = cam.yaw + dYaw
  const pitch = cam.pitch + tiltThatFits(cam.pitch, b, c, dPitch)
  const v = viewOf({ ...cam, yaw, pitch })
  return {
    ...cam,
    yaw,
    pitch,
    x: pivot.x + a * v.rx + b * v.fx + c * v.ux,
    y: pivot.y + b * v.fy + c * v.uy,
    z: pivot.z + a * v.rz + b * v.fz + c * v.uz,
    flight: null,
    glide: null,
  }
}

/** Shift along the camera's own forward, right and up axes. Takes over from a guided move. */
export function move(cam: Camera, forward: number, right: number, up: number): Camera {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw)
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
  return {
    ...cam,
    x: cam.x + forward * cp * sy + right * cy - up * sp * sy,
    y: cam.y + forward * sp + up * cp,
    z: cam.z - forward * cp * cy + right * sy + up * sp * cy,
    flight: null,
    glide: null,
  }
}

/** How much of the viewport's top and bottom other panels cover, CSS pixels. Values that are not usable count as 0. */
export function setCover(cam: Camera, top: number, bottom: number): Camera {
  const coverTop = positive(top, 0), coverBottom = positive(bottom, 0)
  return coverTop === cam.coverTop && coverBottom === cam.coverBottom ? cam : { ...cam, coverTop, coverBottom }
}

/** A new viewport size. The vertical field of view stays, so the view scales with the height. */
export function resize(cam: Camera, width: number, height: number): Camera {
  // A zero or non-finite size would send every word to NaN or the origin.
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) return cam
  return { ...cam, width, height }
}

/** The yaw and pitch that face `to` from `from`, or null when they are the same point.
 *  Straight above or below has no yaw of its own, so `yaw` is kept. */
function facing(from: Vec3, to: Vec3, yaw: number): { yaw: number; pitch: number } | null {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z
  const horizontal = Math.hypot(dx, dz)
  if (horizontal === 0 && dy === 0) return null
  return { yaw: horizontal === 0 ? yaw : Math.atan2(dx, -dz), pitch: clamp(Math.atan2(dy, horizontal), -MAX_PITCH, MAX_PITCH) }
}

/** Turn on the spot to face a point. */
export function lookAt(cam: Camera, target: Vec3): Camera {
  const f = facing(cam, target, cam.yaw)
  return f ? { ...cam, ...f, flight: null, glide: null } : cam
}

/** How far in front of a word a guided move stops, in world units. */
export const FLY_DISTANCE = 40

const smooth = (t: number) => t * t * (3 - 2 * t)

/**
 * Start a guided move to a pose `distance` in front of `target`, approaching
 * along the line from where the camera is and ending facing the word. Advance
 * it with `step`. With `reducedMotion` (or a zero duration) the camera is
 * already at the end pose. A `distance` of 0 or less (or not a number) turns on
 * the spot at once, to face the word, and ignores the duration. Starts from the camera's current pose, so a flight
 * begun mid-flight does not jump.
 */
export function flyTo(cam: Camera, target: Vec3, now: number, durationMs: number, distance = FLY_DISTANCE): Camera {
  // No distance to keep: there is nowhere to fly to, only the word to face.
  if (!(distance > 0)) return lookAt(cam, target)
  const dx = target.x - cam.x, dy = target.y - cam.y, dz = target.z - cam.z
  const length = Math.hypot(dx, dy, dz)
  // On top of the word there is no line to approach along: back off the way we face.
  const dir = length > 0
    ? { x: dx / length, y: dy / length, z: dz / length }
    : { x: Math.cos(cam.pitch) * Math.sin(cam.yaw), y: Math.sin(cam.pitch), z: -Math.cos(cam.pitch) * Math.cos(cam.yaw) }
  const at = { x: target.x - dir.x * distance, y: target.y - dir.y * distance, z: target.z - dir.z * distance }
  const f = facing(at, target, cam.yaw)!
  // Turn the short way round.
  const dYaw = Math.atan2(Math.sin(f.yaw - cam.yaw), Math.cos(f.yaw - cam.yaw))
  const to: Pose = { ...at, yaw: cam.yaw + dYaw, pitch: f.pitch }
  if (cam.reducedMotion || !(durationMs > 0)) return { ...cam, ...to, flight: null, glide: null }
  const from: Pose = { x: cam.x, y: cam.y, z: cam.z, yaw: cam.yaw, pitch: cam.pitch }
  return { ...cam, flight: { from, to, start: now, duration: durationMs }, glide: null }
}

/**
 * The camera as it is at `now`; keep the one returned, not the one passed in.
 * `moving` is true until the flight's end time, including before its start
 * (the camera then holds the start pose), and false once the camera has arrived
 * or was never flying.
 */
export function step(cam: Camera, now: number): { camera: Camera; moving: boolean } {
  if (cam.glide) return stepGlide(cam, cam.glide, now)
  const fl = cam.flight
  if (!fl) return { camera: cam, moving: false }
  const t = (now - fl.start) / fl.duration
  if (t >= 1) return { camera: { ...cam, ...fl.to, flight: null, glide: null }, moving: false }
  const e = smooth(Math.max(0, t))
  const mix = (a: number, b: number) => a + (b - a) * e
  const { from, to } = fl
  return {
    camera: { ...cam, x: mix(from.x, to.x), y: mix(from.y, to.y), z: mix(from.z, to.z), yaw: mix(from.yaw, to.yaw), pitch: mix(from.pitch, to.pitch) },
    moving: true,
  }
}

/**
 * How far from the centre of a ball of words, `radius` across in world units,
 * the camera stands to show all of it with `paddingPx` CSS pixels to spare on
 * the view's narrower side, from whatever side it looks. The near side of a
 * ball looms larger than its middle, so the distance is the one at which the
 * ball's outline, not its middle slice, meets the padding. Hand it to `flyTo`
 * or `glideTo` as the distance. Never nearer than FLY_DISTANCE, so a lone word
 * is not flown into; padding never leaves less than a quarter of the half view.
 */
export function fitDistance(cam: Camera, radius: number, paddingPx: number): number {
  const focal = cam.height / 2 / Math.tan((cam.fov * Math.PI) / 360)
  // What panels cover is not room; a view covered almost whole still keeps a quarter of its height.
  const clear = Math.max(cam.height - cam.coverTop - cam.coverBottom, cam.height / 4)
  const half = Math.min(cam.width, clear) / 2
  const room = Math.max(half - paddingPx, half / 4)
  // The outline of a ball at distance d reaches the angle asin(radius / d) off the axis.
  const d = (radius * Math.hypot(room, focal)) / room
  return d > FLY_DISTANCE ? d : FLY_DISTANCE
}

/** How long a glide's spring takes to close most of a gap, ms. The whole move takes about four of these. */
export const GLIDE_SMOOTH_MS = 520
/** The steepest a glide leaves the camera looking up or down, radians. */
export const GLIDE_MAX_PITCH = 0.5
/** The longest gap between two frames a glide advances by, ms: a tab that slept does not wake mid-leap. */
const GLIDE_MAX_STEP_MS = 50

const CHANNELS = ['x', 'y', 'z', 'logDistance', 'yaw', 'pitch'] as const

/** Where the camera stands for a glide state: `distance` back from the point, along the facing. */
function poseOf(s: GlideState): Pose {
  const d = Math.exp(s.logDistance)
  const cp = Math.cos(s.pitch)
  return {
    x: s.x - cp * Math.sin(s.yaw) * d,
    y: s.y - Math.sin(s.pitch) * d,
    z: s.z + cp * Math.cos(s.yaw) * d,
    yaw: s.yaw,
    pitch: s.pitch,
  }
}

export interface GlideOptions {
  /**
   * Radians the view swings round the point by the time it arrives, which
   * gives the move its fly-by. Given, it starts a new move: the goal faces
   * `turn` round from where the camera faces now. Left out, a glide in
   * progress keeps its facing goal and only its point and distance change.
   */
  turn?: number
  smoothMs?: number
}

/**
 * Start, or re-aim, a damped move that ends `distance` back from `focus`,
 * looking at it. Advance it with `step`. Called while a glide runs, it moves
 * the goal and keeps the camera's speed, so a goal that follows moving words
 * gives one smooth move. With `reducedMotion` the camera is at the goal at
 * once. A focus or distance that is not usable leaves the camera as it was.
 */
export function glideTo(cam: Camera, focus: Vec3, distance: number, now: number, options: GlideOptions = {}): Camera {
  if (![focus.x, focus.y, focus.z].every(Number.isFinite) || !(distance > 0 && distance < Infinity)) return cam
  const running = cam.glide
  const turn = Number.isFinite(options.turn) ? options.turn! : undefined
  const yaw = running && turn === undefined ? running.goal.yaw : cam.yaw + (turn ?? 0)
  const pitch = running && turn === undefined ? running.goal.pitch : clamp(cam.pitch, -GLIDE_MAX_PITCH, GLIDE_MAX_PITCH)
  const goal: GlideState = { x: focus.x, y: focus.y, z: focus.z, logDistance: Math.log(distance), yaw, pitch }
  if (cam.reducedMotion) return { ...cam, ...poseOf(goal), flight: null, glide: null }
  if (running) return { ...cam, glide: { ...running, goal, smoothMs: positive(options.smoothMs, running.smoothMs) } }
  // The point the camera looks at now: as far ahead as the goal's point is away, so the view starts unchanged.
  const gap = Math.hypot(focus.x - cam.x, focus.y - cam.y, focus.z - cam.z)
  const d0 = gap > 0 ? gap : distance
  const cp = Math.cos(cam.pitch)
  const at: GlideState = {
    x: cam.x + cp * Math.sin(cam.yaw) * d0,
    y: cam.y + Math.sin(cam.pitch) * d0,
    z: cam.z - cp * Math.cos(cam.yaw) * d0,
    logDistance: Math.log(d0),
    yaw: cam.yaw,
    pitch: cam.pitch,
  }
  const speed: GlideState = { x: 0, y: 0, z: 0, logDistance: 0, yaw: 0, pitch: 0 }
  return { ...cam, flight: null, glide: { goal, at, speed, last: now, smoothMs: positive(options.smoothMs, GLIDE_SMOOTH_MS) } }
}

/** One step of a critically damped spring, exact for any step length, so a slow frame cannot overshoot. */
function stepGlide(cam: Camera, g: Glide, now: number): { camera: Camera; moving: boolean } {
  const dt = clamp(now - g.last, 0, GLIDE_MAX_STEP_MS) / 1000
  const omega = 2000 / g.smoothMs
  const k = omega * dt
  const decay = 1 / (1 + k + 0.48 * k * k + 0.235 * k * k * k)
  const at = { ...g.at }
  const speed = { ...g.speed }
  let arrived = true
  const d = Math.exp(g.goal.logDistance)
  for (const c of CHANNELS) {
    const gapNow = at[c] - g.goal[c]
    const carry = (speed[c] + omega * gapNow) * dt
    speed[c] = (speed[c] - omega * carry) * decay
    at[c] = g.goal[c] + (gapNow + carry) * decay
    // Close enough that the last cut cannot be seen: a thousandth of the distance, or of a radian.
    const scale = c === 'x' || c === 'y' || c === 'z' ? d : 1
    if (Math.abs(at[c] - g.goal[c]) > 0.001 * scale || Math.abs(speed[c]) > 0.004 * scale) arrived = false
  }
  if (arrived) return { camera: { ...cam, ...poseOf(g.goal), glide: null }, moving: false }
  return { camera: { ...cam, ...poseOf(at), glide: { ...g, at, speed, last: now } }, moving: true }
}
