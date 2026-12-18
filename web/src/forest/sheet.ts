// The forest panel's phone bottom sheet: where a dragged sheet comes to rest.
// Pure: the panel measures the heights and tracks the pointer; this decides.

export type SheetState = 'min' | 'bar' | 'open'

/** Border-box heights in CSS px of each state the sheet can rest in now.
 *  Open exists only while there is a list. */
export interface SheetHeights { min: number; bar: number; open: number | null }

/** A pointer sample: time in ms, clientY in px. */
export interface DragSample { t: number; y: number }

/** Release speed at or above which a drag counts as a flick: 0.5 px/ms is 500 px/s,
 *  about a quarter of a 390 x 844 phone's height in half a second. */
export const FLICK_PX_PER_MS = 0.5

/** Only the end of a drag sets its speed: a pause this long before release is no flick. */
const VELOCITY_WINDOW_MS = 100

function stops(heights: SheetHeights): [SheetState, number][] {
  const all: [SheetState, number | null][] = [['min', heights.min], ['bar', heights.bar], ['open', heights.open]]
  return all.filter((s): s is [SheetState, number] => s[1] !== null)
}

/** Where a sheet released at `height` with `velocity` (px/ms, upward positive) rests.
 *  A flick goes to the next height in its direction; otherwise the nearest wins. */
export function snapSheet(heights: SheetHeights, height: number, velocity: number): SheetState {
  const all = stops(heights)
  if (velocity >= FLICK_PX_PER_MS) return (all.find(([, h]) => h > height) ?? all[all.length - 1])[0]
  if (velocity <= -FLICK_PX_PER_MS) return ([...all].reverse().find(([, h]) => h < height) ?? all[0])[0]
  return all.reduce((best, s) => (Math.abs(s[1] - height) < Math.abs(best[1] - height) ? s : best))[0]
}

/** A dragged height kept between Minimised and the tallest height available. */
export function clampSheetHeight(heights: SheetHeights, height: number): number {
  return Math.min(Math.max(height, heights.min), heights.open ?? heights.bar)
}

/** Upward speed in px/ms over the drag's last VELOCITY_WINDOW_MS. */
export function releaseVelocity(samples: readonly DragSample[]): number {
  const last = samples[samples.length - 1]
  if (!last) return 0
  const first = samples.find(s => s.t >= last.t - VELOCITY_WINDOW_MS)!
  const dt = last.t - first.t
  return dt > 0 ? (first.y - last.y) / dt : 0
}
