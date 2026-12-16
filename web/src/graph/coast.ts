// Smoothing for the player's own turning (a drag or a held key). Each turn the
// input asks for is owed, not applied; every frame pays out a share of what is
// owed, so the view eases after the pointer and coasts to rest once it stops,
// as an orbit control with damping does. Nothing here knows about the camera.

export interface Coast {
  /** Owe a turn of two angles (or any two amounts). */
  push(a: number, b: number): void
  /** Pay out this frame's share into `out`. True while more is owed. */
  take(dtMs: number, out: { a: number; b: number }): boolean
  /** Forget what is owed. */
  clear(): void
  readonly owed: boolean
}

/** How long the view takes to close most of the gap to the pointer, ms. */
export const COAST_MS = 140
/** Below this much owed on both axes, the rest is paid at once: no visible step is left. */
const REST = 1e-4

export function createCoast(smoothMs = COAST_MS): Coast {
  let a = 0
  let b = 0
  return {
    push(da, db) {
      if (!Number.isFinite(da) || !Number.isFinite(db)) return
      a += da
      b += db
    },
    take(dtMs, out) {
      // A share that depends on the frame's length, so 30 and 120 frames a second coast alike.
      const share = dtMs > 0 ? 1 - Math.exp(-dtMs / smoothMs) : 0
      out.a = a * share
      out.b = b * share
      a -= out.a
      b -= out.b
      if (Math.abs(a) < REST && Math.abs(b) < REST) {
        out.a += a
        out.b += b
        a = b = 0
      }
      return a !== 0 || b !== 0
    },
    clear() {
      a = b = 0
    },
    get owed() {
      return a !== 0 || b !== 0
    },
  }
}
