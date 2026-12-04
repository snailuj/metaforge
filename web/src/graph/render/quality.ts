// Quality steps for slow phones: from recent frame times, choose how the next
// frames are drawn. Slow frames step the picture down one rung; frames with
// plenty of room step it back up. The canvas layer never calls this; the
// component records frame times (lib/frame-timer.ts), calls qualityStep once a
// window is full, applies the rung (frame glow, pixel ratio cap) and resets the
// timer whenever the rung changes, since older times were drawn the old way.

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
  /** This is the first window since a step up, so the rung above is on trial. */
  trial: boolean
}

/** A window shorter than this, about a second at 60 frames a second, is too short to judge. */
export const MIN_SAMPLES = 60
/**
 * Frames must have this much room before a step up. The gap up to the pass mark
 * is the hysteresis: a window between the two leaves the rung alone, so a phone
 * near the line does not flap between rungs.
 */
export const HEADROOM_MS = FRAME_BUDGET_MS * 0.5
/**
 * Longest wait, in windows, between tries of a rung that keeps failing. The
 * band alone cannot stop a phone whose rung above costs more than twice this
 * one: it has room here and none there. So a rung that fails on its first
 * window doubles the wait before it is tried again, up to this.
 */
export const MAX_PATIENCE = 32

const atRung = (rung: number, patience: number, trial: boolean): Quality =>
  ({ rung, ...QUALITY_LADDER[rung], calm: 0, patience, trial })

export const FULL_QUALITY: Quality = atRung(0, 1, false)

/** The rung for the next frames, given the frame times drawn at `current`. Pure. */
export function qualityStep(samples: readonly number[], current: Quality): Quality {
  if (samples.length < MIN_SAMPLES) return current
  const { p95 } = summarise(samples, FRAME_BUDGET_MS)
  const last = QUALITY_LADDER.length - 1
  if (p95 > PASS_LIMIT_MS) {
    if (current.rung === last) return { ...current, calm: 0, trial: false }
    const patience = current.trial ? Math.min(MAX_PATIENCE, current.patience * 2) : current.patience
    return atRung(current.rung + 1, patience, false)
  }
  // A rung that holds through its trial has proved itself, so the wait starts afresh.
  const patience = current.trial ? 1 : current.patience
  if (p95 <= HEADROOM_MS && current.rung > 0) {
    const calm = current.calm + 1
    if (calm >= patience) return atRung(current.rung - 1, patience, true)
    return { ...current, calm, patience, trial: false }
  }
  return { ...current, calm: 0, patience, trial: false }
}
