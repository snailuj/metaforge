import { describe, it, expect } from 'vitest'
import { FLICK_PX_PER_MS, clampSheetHeight, releaseVelocity, snapSheet, type SheetHeights } from './sheet'

const withList: SheetHeights = { min: 56, bar: 200, open: 600 }
const noList: SheetHeights = { min: 56, bar: 200, open: null }
const slow = 0
const up = FLICK_PX_PER_MS * 2
const down = -FLICK_PX_PER_MS * 2

describe('snapSheet', () => {
  // Rule: a slow release settles on whichever available height is nearest.
  it.each([
    [56, 'min'], [120, 'min'], [135, 'bar'], [200, 'bar'], [390, 'bar'], [410, 'open'], [600, 'open'],
  ] as const)('a slow release at %ipx settles on %s', (height, state) => {
    expect(snapSheet(withList, height, slow)).toBe(state)
  })

  // Rule: Open exists only with a list, so no release ever reaches it without one.
  it('never picks Open without a list, however high or hard the release', () => {
    expect(snapSheet(noList, 600, slow)).toBe('bar')
    expect(snapSheet(noList, 590, up)).toBe('bar')
    expect(snapSheet(withList, 590, slow)).toBe('open') // the same release with a list does reach it
  })

  // Rule: a flick moves to the next height in its direction from where it was let go, and stops at the ends.
  it.each([
    [206, up, 'open'],     // just above Bar, flicked up: Open, although Bar is nearer
    [194, down, 'min'],    // just below Bar, flicked down: Minimised
    [62, up, 'bar'],
    [590, down, 'bar'],
    [600, up, 'open'],     // nothing above Open
    [56, down, 'min'],     // nothing below Minimised
    [300, up, 'open'],
    [300, down, 'bar'],
  ] as const)('a flick released at %ipx with velocity %f lands on %s', (height, velocity, state) => {
    expect(snapSheet(withList, height, velocity)).toBe(state)
  })

  it('a flick up without a list stops at Bar', () => {
    expect(snapSheet(noList, 62, up)).toBe('bar')
    expect(snapSheet(noList, 206, up)).toBe('bar')
  })

  it('a release just under the flick speed is not a flick', () => {
    const under = FLICK_PX_PER_MS * 0.99
    expect(snapSheet(withList, 206, under)).toBe('bar')
    expect(snapSheet(withList, 194, -under)).toBe('bar')
    expect(snapSheet(withList, 206, FLICK_PX_PER_MS)).toBe('open') // and at the threshold it is
  })
})

describe('clampSheetHeight', () => {
  // Rule: while dragged, the sheet stays between Minimised and the largest height it has.
  it('keeps a dragged height between Minimised and the largest available height', () => {
    expect(clampSheetHeight(withList, 10)).toBe(56)
    expect(clampSheetHeight(withList, 300)).toBe(300)
    expect(clampSheetHeight(withList, 900)).toBe(600)
    expect(clampSheetHeight(noList, 900)).toBe(200)
  })
})

describe('releaseVelocity', () => {
  // Rule: velocity is the rise over the last 100 ms of the drag, upward positive.
  it('measures upward movement over the last 100 ms as positive px per ms', () => {
    expect(releaseVelocity([{ t: 0, y: 500 }, { t: 50, y: 450 }, { t: 100, y: 400 }])).toBeCloseTo(1)
    expect(releaseVelocity([{ t: 0, y: 400 }, { t: 100, y: 450 }])).toBeCloseTo(-0.5)
  })

  it('ignores movement older than 100 ms, so a pause before release is not a flick', () => {
    const fastThenHold = [{ t: 0, y: 800 }, { t: 40, y: 400 }, { t: 300, y: 400 }]
    expect(releaseVelocity(fastThenHold)).toBe(0)
    expect(releaseVelocity([{ t: 0, y: 800 }, { t: 40, y: 400 }])).toBeCloseTo(10) // the same move, released at once
  })

  it('is zero for a single sample or no time', () => {
    expect(releaseVelocity([{ t: 5, y: 100 }])).toBe(0)
    expect(releaseVelocity([{ t: 5, y: 100 }, { t: 5, y: 50 }])).toBe(0)
    expect(releaseVelocity([])).toBe(0)
  })
})
