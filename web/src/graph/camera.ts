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

export interface Camera extends Pose {
  /** Vertical field of view, degrees. */
  fov: number
  near: number
  /** Viewport in CSS pixels. */
  width: number
  height: number
  /** A guided move cuts to its end pose instead of flying. */
  reducedMotion: boolean
  flight: Flight | null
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
  reducedMotion?: boolean
}

export function createCamera(options: CameraOptions = {}): Camera {
  return {
    x: options.x ?? 0,
    y: options.y ?? 0,
    z: options.z ?? 150,
    yaw: options.yaw ?? 0,
    pitch: options.pitch ?? 0,
    fov: options.fov ?? 60,
    near: options.near ?? 1,
    width: options.width ?? 800,
    height: options.height ?? 600,
    reducedMotion: options.reducedMotion ?? false,
    flight: null,
  }
}

/**
 * Turns the world into screen space for one camera state. Build it once per
 * frame, then call it per word: no allocation beyond what the caller passes as
 * `out`. Returns false, leaving `out` untouched, when the point is nearer than
 * the near plane (behind the viewer included).
 */
export function projector(cam: Camera): (x: number, y: number, z: number, worldRadius: number, out: Projected) => boolean {
  const cy = Math.cos(cam.yaw)
  const sy = Math.sin(cam.yaw)
  const cp = Math.cos(cam.pitch)
  const sp = Math.sin(cam.pitch)
  const fx = cp * sy, fy = sp, fz = -cp * cy
  const rx = cy, rz = sy
  const ux = -sp * sy, uy = cp, uz = sp * cy
  const focal = cam.height / 2 / Math.tan((cam.fov * Math.PI) / 360)
  const { x: px, y: py, z: pz, near, width, height } = cam
  return (x, y, z, worldRadius, out) => {
    const dx = x - px, dy = y - py, dz = z - pz
    const depth = dx * fx + dy * fy + dz * fz
    if (!(depth >= near)) return false
    const k = focal / depth
    out.x = width / 2 + (dx * rx + dz * rz) * k
    out.y = height / 2 - (dx * ux + dy * uy + dz * uz) * k
    out.depth = depth
    out.radius = worldRadius * k
    return true
  }
}

/** One word's screen position, or null when it is behind the near plane. */
export function project(cam: Camera, x: number, y: number, z: number, worldRadius: number): Projected | null {
  const out: Projected = { x: 0, y: 0, depth: 0, radius: 0 }
  return projector(cam)(x, y, z, worldRadius, out) ? out : null
}

/** Just inside straight up and down, where yaw and pitch stop being independent. */
export const MAX_PITCH = Math.PI / 2 - 0.01

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Turn by the given angles. A turn by the player takes over from any guided move. */
export function look(cam: Camera, dYaw: number, dPitch: number): Camera {
  return { ...cam, yaw: cam.yaw + dYaw, pitch: clamp(cam.pitch + dPitch, -MAX_PITCH, MAX_PITCH), flight: null }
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
  }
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
  return f ? { ...cam, ...f, flight: null } : cam
}
