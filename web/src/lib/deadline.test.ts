import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Deadline } from './deadline'

// Rule: onDue runs once, at or after the set time by the clock given, and never
// after a clear. The clock runs with the timers, plus any time spent asleep.
describe('Deadline', () => {
  let asleep: number
  let onDue: ReturnType<typeof vi.fn<() => void>>
  let deadline: Deadline
  const pass = (ms: number) => { vi.advanceTimersByTime(ms) }
  const comeBack = () => document.dispatchEvent(new Event('visibilitychange'))

  beforeEach(() => {
    vi.useFakeTimers()
    asleep = 0
    onDue = vi.fn<() => void>()
    deadline = new Deadline(onDue, () => Date.now() + asleep)
  })
  afterEach(() => {
    deadline.clear()
    vi.useRealTimers()
  })

  it('runs once when the time has passed, and not before', () => {
    deadline.set(3_600_000)
    pass(3_599_999)
    expect(onDue).not.toHaveBeenCalled()
    pass(1)
    expect(onDue).toHaveBeenCalledTimes(1)
    pass(10_000_000)
    comeBack()
    expect(onDue).toHaveBeenCalledTimes(1)
  })

  it('never runs once cleared, and leaves no timer behind', () => {
    deadline.set(1000)
    expect(vi.getTimerCount()).toBe(1)
    deadline.clear()
    expect(vi.getTimerCount()).toBe(0)
    pass(5000)
    comeBack()
    expect(onDue).not.toHaveBeenCalled()
  })

  it('a second set replaces the first', () => {
    deadline.set(1000)
    deadline.set(5000)
    expect(vi.getTimerCount()).toBe(1)
    pass(4999)
    expect(onDue).not.toHaveBeenCalled()
    pass(1)
    expect(onDue).toHaveBeenCalledTimes(1)
  })

  // A timer stands still while a laptop sleeps; the clock does not.
  it('runs on coming back to the page when the time passed in its sleep', () => {
    deadline.set(3_600_000)
    comeBack()
    expect(onDue).not.toHaveBeenCalled()
    asleep = 3_600_000
    comeBack()
    expect(onDue).toHaveBeenCalledTimes(1)
  })

  // setTimeout fires at once when asked for more than 24.8 days.
  it('waits out a time longer than one timer can hold, without checking over and over', () => {
    const fortyDays = 40 * 24 * 3_600_000
    let reads = 0
    deadline = new Deadline(onDue, () => { reads++; return Date.now() })
    deadline.set(fortyDays)
    const atStart = reads
    pass(1000)
    expect(reads).toBe(atStart)
    expect(onDue).not.toHaveBeenCalled()
    pass(fortyDays - 1001)
    expect(onDue).not.toHaveBeenCalled()
    pass(1)
    expect(onDue).toHaveBeenCalledTimes(1)
  })
})
