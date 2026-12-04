// Quality steps for slow phones: from recent frame times, choose how the next
// frames are drawn. Slow frames step the picture down one rung; frames with
// plenty of room step it back up. The canvas layer never calls this; the
// component records frame times (lib/frame-timer.ts), calls qualityStep once a
// window is full, applies the rung (frame glow, pixel ratio cap) and resets the
// timer whenever the rung changes, since older times were drawn the old way.
//
// The samples are draw work per frame: the milliseconds from the start of the
// layer's draw to its end, as the speed test's runner records drawMs
// (perf/runner.ts). They are not the time between frames. That time is rounded
// up to the display's refresh, so on a 60 Hz screen it never falls below about
// 16.7 ms and could never show room to spare.

import type { GlowMethod } from '../frame'
import { summarise } from '@/lib/frame-timer'
import { FRAME_BUDGET_MS, PASS_LIMIT_MS } from '@/perf/verdict'

export interface Rung {
  glow: GlowMethod
  /** Largest pixel ratio to draw at; Infinity leaves the screen's own. */
  pixelRatioCap: number
}

/** Best picture first, in the order the plan steps down (Low-spec phones). */
export const QUALITY_LADDER: readonly Rung[] = [
  { glow: 'full', pixelRatioCap: Infinity },
  { glow: 'sprite', pixelRatioCap: Infinity },
  { glow: 'sprite', pixelRatioCap: 2 },
  { glow: 'off', pixelRatioCap: 2 },
]

export interface Quality extends Rung {
  /** Index into QUALITY_LADDER. */
  rung: number
  /** Windows in a row with room to spare at this rung. */
  calm: number
  /** Calm windows needed before trying the rung above. */
  patience: number
  /** Windows this rung must still hold after a step up before it counts as held; 0 once held. */
  proving: number
}

/** A window shorter than this, about a second at 60 frames a second, is too short to judge. */
export const MIN_SAMPLES = 60
/**
 * Draw work at or under this, at p95, is room to try the rung above: half the
 * frame budget, so the rung above may cost up to twice this one and still pass.
 * The gap up to the pass mark is the hysteresis: a window between the two
 * leaves the rung alone, so a phone near the line does not flap between rungs.
 */
export const HEADROOM_MS = FRAME_BUDGET_MS * 0.5
/**
 * Windows a rung must hold after a step up before it counts as held. A rung
 * that fails sooner failed its try, even if it passed its first window, which
 * a phone near the pass mark does about half the time.
 */
export const PROOF_WINDOWS = 8
/**
 * Longest wait, in windows, between tries of a rung that keeps failing. The
 * band alone cannot stop a phone whose rung above costs more than twice this
 * one: it has room here and none there. So a rung that fails within its proof
 * windows doubles the wait before it is tried again, up to this.
 */
export const MAX_PATIENCE = 32

const atRung = (rung: number, patience: number, proving: number): Quality =>
  ({ rung, ...QUALITY_LADDER[rung], calm: 0, patience, proving })

export const FULL_QUALITY: Quality = atRung(0, 1, 0)

/**
 * The rung for the next frames, given the draw work times (ms per frame) drawn
 * at `current`. Pure but for a warning: a time that is not a finite number is a
 * timing bug, so it is logged and left out.
 */
export function qualityStep(samples: readonly number[], current: Quality): Quality {
  const finite = samples.filter(Number.isFinite)
  if (finite.length < samples.length) console.warn('quality: left out', samples.length - finite.length, 'frame times that were not finite numbers')
  if (finite.length < MIN_SAMPLES) return current
  const { p95 } = summarise(finite, FRAME_BUDGET_MS)
  const last = QUALITY_LADDER.length - 1
  if (p95 > PASS_LIMIT_MS) {
    if (current.rung === last) return { ...current, calm: 0, proving: 0 }
    const patience = current.proving > 0 ? Math.min(MAX_PATIENCE, current.patience * 2) : current.patience
    return atRung(current.rung + 1, patience, 0)
  }
  // A rung that holds through its proof windows has proved itself, so the wait starts afresh.
  const patience = current.proving === 1 ? 1 : current.patience
  const proving = Math.max(0, current.proving - 1)
  if (p95 <= HEADROOM_MS && current.rung > 0) {
    const calm = current.calm + 1
    if (calm >= patience) return atRung(current.rung - 1, patience, PROOF_WINDOWS)
    return { ...current, calm, patience, proving }
  }
  return { ...current, calm: 0, patience, proving }
}
