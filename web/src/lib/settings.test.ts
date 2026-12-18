import { describe, it, expect, vi } from 'vitest'
import { holdGraphEnabled, reachSetting, storeReach } from './settings'

describe('hold-graph setting', () => {
  // Rule: holding the graph still during arrivals is off unless the hidden key says '1'.
  it('is off by default and on only for the stored value 1', () => {
    expect(holdGraphEnabled(() => null)).toBe(false)
    expect(holdGraphEnabled(() => '0')).toBe(false)
    expect(holdGraphEnabled(() => '1')).toBe(true)
  })

  // Rule: storage that throws leaves the setting off and is logged.
  it('treats unreadable storage as off and logs it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(holdGraphEnabled(() => { throw new Error('blocked') })).toBe(false)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  // Rule: the default reader uses the 'mf-hold-graph' key.
  it('reads the mf-hold-graph key by default', () => {
    localStorage.setItem('mf-hold-graph', '1')
    expect(holdGraphEnabled()).toBe(true)
    localStorage.removeItem('mf-hold-graph')
    expect(holdGraphEnabled()).toBe(false)
  })
})

describe('reach setting', () => {
  // Rule: reach is 1, 2 or 3; a missing or other stored value reads as 2.
  it('reads 1, 2 and 3 as stored and anything else as 2', () => {
    expect(reachSetting(() => '1')).toBe(1)
    expect(reachSetting(() => '3')).toBe(3)
    expect(reachSetting(() => '2')).toBe(2)
    expect(reachSetting(() => null)).toBe(2)
    for (const bad of ['0', '4', '', 'abc', '1.5', ' 3']) expect(reachSetting(() => bad)).toBe(2)
  })

  // Rule: an invalid stored value is logged at debug, a missing one is not.
  it('logs an invalid stored value at debug', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    reachSetting(() => null)
    expect(debug).not.toHaveBeenCalled()
    reachSetting(() => '9')
    expect(debug).toHaveBeenCalledTimes(1)
    debug.mockRestore()
  })

  // Rule: storage that throws reads as 2 and is logged.
  it('reads unreadable storage as 2 and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(reachSetting(() => { throw new Error('blocked') })).toBe(2)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  // Rule: a stored reach survives a reload, so the default reader and writer share the 'mf-reach' key.
  it('stores under mf-reach and reads it back by default', () => {
    storeReach(3)
    expect(localStorage.getItem('mf-reach')).toBe('3')
    expect(reachSetting()).toBe(3)
    localStorage.removeItem('mf-reach')
    expect(reachSetting()).toBe(2)
  })

  // Rule: a storage error on write is logged, not thrown.
  it('warns instead of throwing when storage rejects the write', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full') })
    expect(() => storeReach(1)).not.toThrow()
    expect(warn).toHaveBeenCalled()
    set.mockRestore()
    warn.mockRestore()
  })
})
