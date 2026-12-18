import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mulberry32 } from '@/lib/random'
import { attachInput, speedsFor, type InputHandlers, type InputOptions } from './input'

// Synthetic events for happy-dom. Coordinates are client coordinates; the element
// sits at the origin unless a test moves it.
let el: HTMLElement
let calls: Array<[string, ...number[]]>

// A mouse release inside the element hovers again. Only the hover tests care to see it.
let recordHover = false
function recorder(extra: Partial<InputHandlers> = {}): InputHandlers {
  const log = (name: string) => (...args: number[]) => { calls.push([name, ...args]) }
  const hoverLog = (name: string) => (...args: number[]) => { if (recordHover) calls.push([name, ...args]) }
  return {
    look: log('look'), orbit: log('orbit'), move: log('move'), hover: hoverLog('hover'), hoverEnd: hoverLog('hoverEnd'),
    select: log('select'), activate: log('activate'), copy: log('copy'),
    ...extra,
  }
}
const names = () => calls.map(c => c[0])
const only = (name: string) => calls.filter(c => c[0] === name)
const sum = (name: string, col: number) => only(name).reduce((t, c) => t + c[col], 0)

type PointerInit = { id?: number; primary?: boolean; type?: 'mouse' | 'touch' | 'pen'; x: number; y: number; button?: number; buttons?: number; shift?: boolean }
function pointer(type: string, target: EventTarget, init: PointerInit) {
  const pointerType = init.type ?? 'mouse'
  const e = new PointerEvent(type, {
    pointerId: init.id ?? 1, pointerType, clientX: init.x, clientY: init.y, bubbles: true, cancelable: true,
    button: init.button ?? 0, buttons: init.buttons ?? 0, isPrimary: init.primary ?? true, shiftKey: init.shift ?? false,
  })
  target.dispatchEvent(e)
  return e
}
const down = (init: PointerInit, target: EventTarget = el) => pointer('pointerdown', target, { buttons: 1, ...init })
const moveTo = (init: PointerInit, target: EventTarget = el) => pointer('pointermove', target, init)
const up = (init: PointerInit, target: EventTarget = el) => pointer('pointerup', target, { buttons: 0, ...init })
const cancel = (init: PointerInit, target: EventTarget = el) => pointer('pointercancel', target, { buttons: 0, ...init })

// Inputs also listen on the window, so a test that leaves one attached would hear the next test's events.
let detachers: Array<() => void> = []
function attach(options: InputOptions = {}, extra: Partial<InputHandlers> = {}, target: HTMLElement = el) {
  const detach = attachInput(target, recorder(extra), options)
  detachers.push(detach)
  return detach
}

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ''
  el = document.createElement('div')
  el.tabIndex = 0
  document.body.appendChild(el)
  placeAt(0, 0)
  recordHover = false
  calls = []
})
afterEach(() => {
  for (const d of detachers) d()
  detachers = []
  vi.useRealTimers()
})

describe('Drag-Turns-The-Graph: a press that moves past the slop turns the graph round its pivot by the distance travelled, and never selects', () => {
  it('turns by the distance dragged, in radians per CSS pixel, so the graph follows the pointer', () => {
    attach({ orbitSpeed: 0.01, lookSpeed: 0.5, dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 110, y: 100, buttons: 1 })
    // Dragging right swings the camera left round the pivot (positive yaw); dragging down raises it to look down.
    expect(only('orbit')).toHaveLength(1)
    expect(only('orbit')[0][1]).toBeCloseTo(0.1, 12)
    expect(only('orbit')[0][2]).toBeCloseTo(0, 12)
    moveTo({ x: 110, y: 120, buttons: 1 })
    expect(only('orbit')[1][1]).toBeCloseTo(0, 12)
    expect(only('orbit')[1][2]).toBeCloseTo(-0.2, 12)
    expect(only('look')).toHaveLength(0)
  })

  it('does not turn while the press stays inside the slop, and then catches up on the whole distance', () => {
    attach({ orbitSpeed: 0.01, dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 102, y: 101, buttons: 1 })
    moveTo({ x: 99, y: 98, buttons: 1 })
    expect(only('orbit')).toHaveLength(0)
    moveTo({ x: 106, y: 100, buttons: 1 })
    // Nothing the pointer travelled is lost: the first turn carries all 6 px.
    expect(only('orbit')[0][1]).toBeCloseTo(0.06, 12)
  })

  it('a drag never selects, even if it ends where it began', () => {
    attach({ dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 140, y: 100, buttons: 1 })
    moveTo({ x: 100, y: 100, buttons: 1 })
    up({ x: 100, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(names()).not.toContain('select')
    expect(names()).not.toContain('activate')
  })

  it('asks the browser to keep sending the pointer after it leaves the element', () => {
    attach()
    const spy = vi.spyOn(el, 'setPointerCapture')
    down({ id: 7, x: 5, y: 5 })
    expect(spy).toHaveBeenCalledWith(7)
  })

  it('ignores a press with the right or middle button', () => {
    attach({ dragSlop: 4 })
    down({ x: 100, y: 100, button: 2 })
    moveTo({ x: 160, y: 100, buttons: 2 })
    up({ x: 160, y: 100, button: 2 })
    vi.advanceTimersByTime(1000)
    expect(calls).toEqual([])
  })

  it('gives the element keyboard focus on press, so the keys work after a click', () => {
    attach()
    down({ x: 1, y: 1 })
    expect(document.activeElement).toBe(el)
  })

  it('detach stops every intent and drops a gesture in progress', () => {
    const detach = attach({ dragSlop: 4 })
    down({ x: 100, y: 100 })
    detach()
    moveTo({ x: 160, y: 100, buttons: 1 })
    up({ x: 160, y: 100 })
    down({ x: 5, y: 5 })
    up({ x: 5, y: 5 })
    vi.advanceTimersByTime(1000)
    expect(calls).toEqual([])
  })
})

const tap = (x: number, y: number, type: 'mouse' | 'touch' | 'pen' = 'mouse', id = 1) => {
  down({ id, type, x, y })
  up({ id, type, x, y })
}

function placeAt(left: number, top: number, width = 800, height = 600) {
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) })
}

describe('Shift-Drag-Looks: Shift on a mouse or pen move turns the camera in place instead of the graph, and every pixel dragged goes to exactly one of the two', () => {
  const rand = mulberry32(0x5f17)
  const between = (lo: number, hi: number) => lo + (hi - lo) * rand()
  /** A first step well past either slop, so every move after the press is a drag. */
  const firstStep = () => (rand() < 0.5 ? -1 : 1) * between(15, 40)

  it('splits many random mouse and pen drags between orbit and look by the Shift on each move', () => {
    attach({ orbitSpeed: 0.01, lookSpeed: 0.002, dragSlop: 4 })
    let looks = 0
    let orbits = 0
    for (let i = 0; i < 200; i++) {
      const type = rand() < 0.5 ? 'mouse' : 'pen'
      calls = []
      let x = 400
      let y = 300
      down({ type, x, y })
      const want = { orbitYaw: 0, orbitPitch: 0, lookYaw: 0, lookPitch: 0, orbits: 0, looks: 0 }
      for (let k = 0; k < 10; k++) {
        const dx = k === 0 ? firstStep() : between(-30, 30)
        const dy = between(-30, 30)
        const shift = rand() < 0.5
        x += dx
        y += dy
        moveTo({ type, x, y, buttons: 1, shift })
        if (shift) {
          want.lookYaw -= dx * 0.002
          want.lookPitch += dy * 0.002
          want.looks++
        } else {
          want.orbitYaw += dx * 0.01
          want.orbitPitch -= dy * 0.01
          want.orbits++
        }
      }
      up({ type, x, y })
      expect(only('orbit')).toHaveLength(want.orbits)
      expect(only('look')).toHaveLength(want.looks)
      expect(sum('orbit', 1)).toBeCloseTo(want.orbitYaw, 9)
      expect(sum('orbit', 2)).toBeCloseTo(want.orbitPitch, 9)
      expect(sum('look', 1)).toBeCloseTo(want.lookYaw, 9)
      expect(sum('look', 2)).toBeCloseTo(want.lookPitch, 9)
      looks += want.looks
      orbits += want.orbits
    }
    expect(looks).toBeGreaterThan(500)
    expect(orbits).toBeGreaterThan(500)
  })

  it('Shift held at the press looks; let go mid-drag, the next move turns the graph; pressed again, it looks again', () => {
    attach({ orbitSpeed: 0.01, lookSpeed: 0.002, dragSlop: 4 })
    down({ x: 100, y: 100, shift: true })
    moveTo({ x: 120, y: 100, buttons: 1, shift: true })
    moveTo({ x: 130, y: 100, buttons: 1, shift: false })
    moveTo({ x: 140, y: 100, buttons: 1, shift: true })
    expect(names()).toEqual(['look', 'orbit', 'look'])
    expect(calls[0][1]).toBeCloseTo(-0.04, 12)
    expect(calls[1][1]).toBeCloseTo(0.1, 12)
  })

  it('touch never looks: a one-finger drag turns the graph whatever Shift says', () => {
    attach({ orbitSpeed: 0.01, lookSpeed: 0.002, touchSlop: 10 })
    let moves = 0
    for (let i = 0; i < 100; i++) {
      calls = []
      let x = 400
      let y = 300
      down({ type: 'touch', id: 1, x, y })
      let yaw = 0
      let pitch = 0
      for (let k = 0; k < 8; k++) {
        const dx = k === 0 ? firstStep() : between(-30, 30)
        const dy = between(-30, 30)
        x += dx
        y += dy
        moveTo({ type: 'touch', id: 1, x, y, buttons: 1, shift: rand() < 0.5 })
        yaw += dx * 0.01
        pitch -= dy * 0.01
        moves++
      }
      up({ type: 'touch', id: 1, x, y })
      vi.advanceTimersByTime(1000)
      expect(only('look')).toHaveLength(0)
      expect(only('orbit')).toHaveLength(8)
      expect(sum('orbit', 1)).toBeCloseTo(yaw, 9)
      expect(sum('orbit', 2)).toBeCloseTo(pitch, 9)
    }
    expect(moves).toBe(800)
  })
})

describe('Tap-Or-Double: a click or tap selects once, after the double-click wait; a second within the slop activates instead and selects nothing', () => {
  it('selects once, in element coordinates, only after the wait', () => {
    placeAt(10, 20)
    attach({ doubleTapMs: 300 })
    tap(110, 220, 'touch')
    expect(calls).toEqual([])
    vi.advanceTimersByTime(299)
    expect(calls).toEqual([])
    vi.advanceTimersByTime(1)
    expect(calls).toEqual([['select', 100, 200]])
    vi.advanceTimersByTime(5000)
    expect(only('select')).toHaveLength(1)
  })

  it('a second tap inside the wait and the slop activates at the second point and never selects', () => {
    attach({ doubleTapMs: 300, doubleTapSlop: 24 })
    tap(100, 100, 'touch')
    vi.advanceTimersByTime(200)
    tap(110, 108, 'touch')
    vi.advanceTimersByTime(2000)
    expect(calls).toEqual([['activate', 110, 108]])
  })

  it('a second tap after the wait is a new first tap: the first selects, the second waits on its own', () => {
    attach({ doubleTapMs: 300 })
    tap(100, 100)
    vi.advanceTimersByTime(300)
    tap(100, 100)
    expect(names()).toEqual(['select'])
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['select', 'select'])
    expect(names()).not.toContain('activate')
  })

  it('a second tap too far away flushes the first select at once and waits on its own', () => {
    attach({ doubleTapMs: 300, doubleTapSlop: 24 })
    tap(100, 100)
    vi.advanceTimersByTime(100)
    tap(300, 300)
    expect(calls).toEqual([['select', 100, 100]])
    vi.advanceTimersByTime(300)
    expect(calls).toEqual([['select', 100, 100], ['select', 300, 300]])
  })

  it('a third tap after a double starts afresh and does not activate again', () => {
    attach({ doubleTapMs: 300 })
    tap(100, 100)
    tap(100, 100)
    tap(100, 100)
    expect(names()).toEqual(['activate'])
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['activate', 'select'])
  })

  it('a tap on nothing selects at once, with no wait', () => {
    attach({}, { isTarget: () => false })
    tap(100, 100)
    expect(calls).toEqual([['select', 100, 100]])
  })

  it('asks isTarget with element coordinates', () => {
    placeAt(10, 20)
    const isTarget = vi.fn(() => true)
    attach({}, { isTarget })
    tap(110, 220)
    expect(isTarget).toHaveBeenCalledWith(100, 200)
  })

  it('a press that moves more than the slop is a drag, not a tap, for touch and mouse', () => {
    attach({ dragSlop: 4, touchSlop: 10 })
    down({ type: 'touch', x: 100, y: 100 })
    moveTo({ type: 'touch', x: 108, y: 100 }) // inside the finger slop
    up({ type: 'touch', x: 108, y: 100 })
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['select'])
    calls = []
    down({ type: 'mouse', x: 100, y: 100 })
    moveTo({ type: 'mouse', x: 108, y: 100, buttons: 1 }) // past the mouse slop
    up({ type: 'mouse', x: 108, y: 100 })
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['orbit'])
  })

  it('detach drops a tap that is waiting', () => {
    const detach = attach({ doubleTapMs: 300 })
    tap(100, 100)
    detach()
    vi.advanceTimersByTime(1000)
    expect(calls).toEqual([])
  })

  it('a drag between two taps does not turn the first tap into a double', () => {
    attach({ doubleTapMs: 300, dragSlop: 4 })
    tap(100, 100)
    down({ x: 100, y: 100 })
    moveTo({ x: 160, y: 100, buttons: 1 })
    up({ x: 160, y: 100 })
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['orbit', 'select'])
  })
})

describe('Long-Press-Copies: a touch or pen press held still copies once and never also selects', () => {
  it('copies after the hold, in element coordinates', () => {
    placeAt(10, 20)
    attach({ longPressMs: 500 })
    down({ type: 'touch', x: 110, y: 220 })
    vi.advanceTimersByTime(499)
    expect(calls).toEqual([])
    vi.advanceTimersByTime(1)
    expect(calls).toEqual([['copy', 100, 200]])
  })

  it('lifting after the copy emits nothing more, and the next tap is a fresh first tap', () => {
    attach({ longPressMs: 500, doubleTapMs: 300 })
    down({ type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(600)
    up({ type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['copy'])
    tap(100, 100, 'touch')
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['copy', 'select'])
  })

  it('movement past the slop cancels it, and the press becomes a drag', () => {
    attach({ longPressMs: 500, touchSlop: 10 })
    down({ type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(300)
    moveTo({ type: 'touch', x: 130, y: 100, buttons: 1 })
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['orbit'])
  })

  it('movement inside the slop does not cancel it', () => {
    attach({ longPressMs: 500, touchSlop: 10 })
    down({ type: 'touch', x: 100, y: 100 })
    moveTo({ type: 'touch', x: 104, y: 103, buttons: 1 })
    vi.advanceTimersByTime(500)
    expect(names()).toEqual(['copy'])
  })

  it('lifting early cancels it', () => {
    attach({ longPressMs: 500, doubleTapMs: 300 })
    tap(100, 100, 'touch')
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['select'])
  })

  it('on nothing it does not copy and the lift is an ordinary tap', () => {
    attach({ longPressMs: 500 }, { isTarget: () => false })
    down({ type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(600)
    up({ type: 'touch', x: 100, y: 100 })
    expect(calls).toEqual([['select', 100, 100]])
  })

  it('a mouse press held still does not copy', () => {
    attach({ longPressMs: 500 })
    down({ x: 100, y: 100 })
    vi.advanceTimersByTime(2000)
    expect(calls).toEqual([])
  })

  it('works for a pen as for a finger', () => {
    attach({ longPressMs: 500 })
    down({ type: 'pen', x: 100, y: 100 })
    vi.advanceTimersByTime(500)
    expect(names()).toEqual(['copy'])
  })

  it('detach cancels a hold in progress', () => {
    const detach = attach({ longPressMs: 500 })
    down({ type: 'touch', x: 100, y: 100 })
    detach()
    vi.advanceTimersByTime(1000)
    expect(calls).toEqual([])
  })
})

describe('Right-Click-Copies: a right click asks the component, and the browser menu stays unless the component says it handled it', () => {
  const contextmenu = (x: number, y: number, init: MouseEventInit = {}) => {
    const e = new MouseEvent('contextmenu', { clientX: x, clientY: y, bubbles: true, cancelable: true, ...init })
    el.dispatchEvent(e)
    return e
  }

  it('reports the point and suppresses the menu when the handler returns true', () => {
    placeAt(10, 20)
    const context = vi.fn(() => true)
    attach({}, { context })
    const e = contextmenu(110, 220)
    expect(context).toHaveBeenCalledWith(100, 200)
    expect(e.defaultPrevented).toBe(true)
  })

  it('leaves the browser menu when the handler returns false or is absent', () => {
    attach({}, { context: () => false })
    expect(contextmenu(5, 5).defaultPrevented).toBe(false)
    const bare = document.createElement('div')
    document.body.appendChild(bare)
    attach({}, {}, bare)
    const e = new MouseEvent('contextmenu', { cancelable: true, bubbles: true })
    bare.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(false)
  })

  it('swallows the menu a long press raises, and does not copy a second time', () => {
    const context = vi.fn(() => true)
    attach({ longPressMs: 500 }, { context })
    down({ type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(500)
    const e = contextmenu(100, 100)
    expect(e.defaultPrevented).toBe(true)
    expect(context).not.toHaveBeenCalled()
    expect(names()).toEqual(['copy'])
  })

  it('still swallows it when the browser raises it just after the finger lifts', () => {
    const context = vi.fn(() => true)
    attach({ longPressMs: 500 }, { context })
    down({ type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(500)
    up({ type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(200)
    expect(contextmenu(100, 100).defaultPrevented).toBe(true)
    expect(context).not.toHaveBeenCalled()
    // A real right click much later is a mouse's again.
    vi.advanceTimersByTime(2000)
    contextmenu(100, 100)
    expect(context).toHaveBeenCalledTimes(1)
  })

  it('swallows the menu that follows a pointercancel, which Android sends when a long press raises it', () => {
    const context = vi.fn(() => true)
    attach({ longPressMs: 500 }, { context })
    down({ type: 'touch', x: 100, y: 100 })
    cancel({ type: 'touch', x: 100, y: 100 })
    expect(contextmenu(100, 100).defaultPrevented).toBe(true)
    expect(context).not.toHaveBeenCalled()
  })

  it('does not start a gesture from the right button, so no select follows', () => {
    attach({}, { context: () => true })
    down({ x: 100, y: 100, button: 2, buttons: 2 })
    contextmenu(100, 100)
    up({ x: 100, y: 100, button: 2 })
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual([])
  })
})

describe('Hover-Is-For-A-Pointer-That-Hovers: mouse and pen hover over the element; touch never does', () => {
  beforeEach(() => { recordHover = true })

  it('reports a moving mouse in element coordinates', () => {
    placeAt(10, 20)
    attach()
    moveTo({ x: 60, y: 70 })
    expect(calls).toEqual([['hover', 50, 50]])
  })

  it('reports a hovering pen but never a touch', () => {
    attach()
    moveTo({ type: 'pen', x: 5, y: 5 })
    moveTo({ type: 'touch', id: 2, x: 9, y: 9 })
    expect(calls).toEqual([['hover', 5, 5]])
  })

  it('reports nothing while a button is down on an unrelated pointer move', () => {
    attach()
    moveTo({ x: 5, y: 5, buttons: 2 })
    expect(calls).toEqual([])
  })

  it('a drag clears the hover, reports none while it runs, and hover resumes at the release point inside the element', () => {
    placeAt(0, 0, 800, 600)
    attach({ dragSlop: 4 })
    moveTo({ x: 100, y: 100 })
    down({ x: 100, y: 100 })
    moveTo({ x: 200, y: 100, buttons: 1 })
    moveTo({ x: 300, y: 100, buttons: 1 })
    expect(names()).toEqual(['hover', 'hoverEnd', 'orbit', 'orbit'])
    up({ x: 300, y: 100 })
    expect(calls[calls.length - 1]).toEqual(['hover', 300, 100])
  })

  it('a drag released outside the element leaves no hover', () => {
    placeAt(0, 0, 800, 600)
    attach({ dragSlop: 4 })
    moveTo({ x: 700, y: 100 })
    down({ x: 700, y: 100 })
    moveTo({ x: 900, y: 100, buttons: 1 })
    up({ x: 900, y: 100 })
    expect(names()).toEqual(['hover', 'hoverEnd', 'orbit'])
  })

  it('ends the hover when the mouse leaves, once, and not again until it hovers again', () => {
    attach()
    moveTo({ x: 5, y: 5 })
    el.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', pointerId: 1 }))
    el.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', pointerId: 1 }))
    expect(names()).toEqual(['hover', 'hoverEnd'])
  })

  it('a tap with a finger leaves no hover behind', () => {
    attach()
    tap(100, 100, 'touch')
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['select'])
  })

  it('a mouse leaving while a button is held does not end the gesture, or the hover that was showing', () => {
    attach({ dragSlop: 4 })
    moveTo({ x: 100, y: 100 })
    down({ x: 100, y: 100 })
    el.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', pointerId: 1 }))
    // A leave that ended the hover would show here, before the drag has begun.
    expect(names()).toEqual(['hover'])
    moveTo({ x: 200, y: 100, buttons: 1 })
    expect(names()).toEqual(['hover', 'hoverEnd', 'orbit'])
  })
})

// As a browser reports them: the first finger of a touch is primary, the rest are not.
const finger = (id: number, x: number, y: number, buttons = 1) => ({ id, type: 'touch' as const, x, y, buttons, primary: id === 1 })

describe('Two-Fingers-Move: pinch moves forward and back, two-finger drag slides, and a gesture never mixes with a one-finger drag or a tap', () => {
  it('spreading the fingers moves forward by the change in spread', () => {
    attach({ pinchSpeed: 0.5, slideSpeed: 0.3 })
    down(finger(1, 100, 200))
    down(finger(2, 200, 200))
    moveTo(finger(2, 260, 200))
    expect(only('move')).toHaveLength(1)
    const [, forward, right, up] = only('move')[0]
    expect(forward).toBeCloseTo(60 * 0.5, 9)
    // The midpoint moved 30 px right: the world follows, so the camera slides left.
    expect(right).toBeCloseTo(-30 * 0.3, 9)
    expect(up).toBeCloseTo(0, 9)
  })

  it('pinching in moves back', () => {
    attach({ pinchSpeed: 1 })
    down(finger(1, 100, 200))
    down(finger(2, 300, 200))
    moveTo(finger(2, 250, 200))
    expect(sum('move', 1)).toBeCloseTo(-50, 9)
  })

  it('moving both fingers together slides without moving forward', () => {
    attach({ pinchSpeed: 0.5, slideSpeed: 0.3 })
    down(finger(1, 100, 200))
    down(finger(2, 200, 200))
    moveTo(finger(1, 100, 240))
    moveTo(finger(2, 200, 240))
    // Both fingers moved 40 px down in two events; the spread is the same at the end.
    expect(sum('move', 1)).toBeCloseTo(0, 9)
    expect(sum('move', 3)).toBeCloseTo(40 * 0.3, 9)
    expect(names().every(n => n === 'move')).toBe(true)
  })

  it('a second finger landing mid-drag stops the turn, and the first move after it does not jump', () => {
    attach({ orbitSpeed: 0.01, pinchSpeed: 1, slideSpeed: 1, touchSlop: 10 })
    down(finger(1, 100, 100))
    moveTo(finger(1, 150, 100))
    expect(only('orbit')).toHaveLength(1)
    down(finger(2, 300, 300))
    moveTo(finger(2, 300, 310))
    // One turn before the second finger, none after. The move is the 10 px travelled, not the fingers' distance apart.
    expect(only('orbit')).toHaveLength(1)
    expect(Math.abs(sum('move', 1))).toBeLessThan(11)
    expect(Math.abs(sum('move', 3))).toBeLessThan(11)
    expect(only('move').length).toBeGreaterThan(0)
  })

  it('a second finger on a still press cancels the long press and the tap', () => {
    attach({ longPressMs: 500, doubleTapMs: 300 })
    down(finger(1, 100, 100))
    down(finger(2, 200, 100))
    vi.advanceTimersByTime(1000)
    up({ id: 2, type: 'touch', x: 200, y: 100 })
    up({ id: 1, type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(calls).toEqual([])
  })

  it('after one finger lifts, the one left turns the graph again once it has moved a fresh slop from where the pinch ended, and never taps', () => {
    attach({ orbitSpeed: 0.01, touchSlop: 10, doubleTapMs: 300 })
    down(finger(1, 100, 100))
    down(finger(2, 200, 100))
    moveTo(finger(1, 90, 100))
    up({ id: 2, type: 'touch', x: 200, y: 100 })
    calls = []
    // Inside a fresh slop of the pinch's end: nothing yet.
    moveTo(finger(1, 95, 100))
    expect(calls).toEqual([])
    // Past it: the turn covers the distance since the pinch ended (30 px), not since the first press.
    moveTo(finger(1, 60, 100))
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('orbit')
    expect(calls[0][1]).toBeCloseTo(-0.3, 9)
    moveTo(finger(1, 50, 100))
    expect(calls[1][1]).toBeCloseTo(-0.1, 9)
    up({ id: 1, type: 'touch', x: 50, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['orbit', 'orbit'])
  })

  it('the finger left after a pinch is never a tap or a long press, however still it is', () => {
    attach({ longPressMs: 500, doubleTapMs: 300 })
    down(finger(1, 100, 100))
    down(finger(2, 200, 100))
    up({ id: 2, type: 'touch', x: 200, y: 100 })
    vi.advanceTimersByTime(1000)
    up({ id: 1, type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(calls).toEqual([])
  })

  it('after every finger is up a new press works as usual', () => {
    attach({ orbitSpeed: 0.01, touchSlop: 10, doubleTapMs: 300 })
    down(finger(1, 100, 100))
    down(finger(2, 200, 100))
    up({ id: 2, type: 'touch', x: 200, y: 100 })
    up({ id: 1, type: 'touch', x: 100, y: 100 })
    tap(100, 100, 'touch')
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['select'])
  })

  it('a finger that lands while one is left after a pinch makes a pinch again', () => {
    attach({ pinchSpeed: 1 })
    down(finger(1, 100, 100))
    down(finger(2, 200, 100))
    up({ id: 2, type: 'touch', x: 200, y: 100 })
    down(finger(3, 400, 100))
    moveTo(finger(3, 450, 100))
    expect(names()).toEqual(['move'])
    expect(calls[0][1]).toBeCloseTo(50, 9)
  })

  it('a third finger changes nothing in a pinch', () => {
    attach({ pinchSpeed: 1, slideSpeed: 0 })
    down(finger(1, 100, 100))
    down(finger(2, 200, 100))
    down(finger(3, 400, 400))
    moveTo(finger(3, 500, 500))
    expect(calls).toEqual([])
    moveTo(finger(2, 230, 100))
    expect(sum('move', 1)).toBeCloseTo(30, 9)
  })

  it('a mouse or pen cannot join a finger in a pinch, and a finger cannot join a mouse drag', () => {
    attach({ pinchSpeed: 1, dragSlop: 4 })
    down(finger(1, 100, 100))
    down({ id: 5, type: 'pen', x: 300, y: 100 })
    moveTo({ id: 5, type: 'pen', x: 400, y: 100, buttons: 1 })
    expect(calls).toEqual([])
    up({ id: 1, type: 'touch', x: 100, y: 100 })
    calls = []
    down({ id: 1, type: 'mouse', x: 100, y: 100 })
    down(finger(2, 300, 100))
    moveTo(finger(2, 400, 100))
    moveTo({ id: 1, type: 'mouse', x: 120, y: 100, buttons: 1 })
    expect(names()).toEqual(['orbit'])
  })
})

describe('Gesture-Always-Ends: a cancel, a lost capture, a release outside or a blur ends the gesture without selecting', () => {
  it('pointercancel mid-drag ends the drag and selects nothing, and the next press works', () => {
    attach({ dragSlop: 4, doubleTapMs: 300 })
    down({ x: 100, y: 100 })
    moveTo({ x: 150, y: 100, buttons: 1 })
    cancel({ x: 150, y: 100 })
    moveTo({ x: 200, y: 100, buttons: 1 })
    vi.advanceTimersByTime(1000)
    expect(only('orbit')).toHaveLength(1)
    expect(names()).not.toContain('select')
    calls = []
    down({ x: 100, y: 100 })
    moveTo({ x: 150, y: 100, buttons: 1 })
    expect(only('orbit')).toHaveLength(1)
  })

  it('pointercancel on a still press is not a tap and not a copy', () => {
    attach({ longPressMs: 500, doubleTapMs: 300 })
    down(finger(1, 100, 100))
    cancel({ id: 1, type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(2000)
    expect(calls).toEqual([])
  })

  it('pointercancel of one finger of a pinch leaves the other free to drag, and a cancel of that one ends it', () => {
    attach({ pinchSpeed: 1, orbitSpeed: 0.01, touchSlop: 10 })
    down(finger(1, 100, 100))
    down(finger(2, 200, 100))
    cancel({ id: 2, type: 'touch', x: 200, y: 100 })
    moveTo(finger(1, 150, 100))
    expect(names()).toEqual(['orbit'])
    cancel({ id: 1, type: 'touch', x: 150, y: 100 })
    moveTo(finger(1, 250, 100))
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['orbit'])
  })

  it('after a long press the finger stays spent: moving it turns nothing, and lifting it does nothing', () => {
    attach({ longPressMs: 500, touchSlop: 10, doubleTapMs: 300 })
    down(finger(1, 100, 100))
    vi.advanceTimersByTime(500)
    moveTo(finger(1, 200, 100))
    up({ id: 1, type: 'touch', x: 200, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['copy'])
  })

  it('a drag released outside the element, where only the window hears it, still ends', () => {
    attach({ dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 150, y: 100, buttons: 1 })
    up({ x: 900, y: 900 }, document.body)
    moveTo({ x: 200, y: 100, buttons: 1 })
    vi.advanceTimersByTime(1000)
    expect(only('orbit')).toHaveLength(1)
    expect(names()).not.toContain('select')
  })

  it('a cancel heard only by the window also ends it', () => {
    attach({ dragSlop: 4 })
    down({ x: 100, y: 100 })
    cancel({ x: 150, y: 100 }, document.body)
    moveTo({ x: 200, y: 100, buttons: 1 })
    expect(calls).toEqual([])
  })

  it('a cancel heard only by the window is not a tap even when the pointer never moved', () => {
    attach({ doubleTapMs: 300 })
    down({ x: 100, y: 100 })
    cancel({ x: 100, y: 100 }, document.body)
    up({ x: 100, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(calls).toEqual([])
  })

  it('a lost pointer capture while the pointer is down ends the gesture; after a normal release it changes nothing', () => {
    attach({ dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 150, y: 100, buttons: 1 })
    el.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, pointerType: 'mouse', bubbles: false }))
    moveTo({ x: 200, y: 100, buttons: 1 })
    expect(only('orbit')).toHaveLength(1)
    calls = []
    tap(100, 100, 'touch')
    el.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, pointerType: 'touch' }))
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['select'])
  })

  it('a window blur mid-drag drops the gesture, and a late move does nothing', () => {
    attach({ dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 150, y: 100, buttons: 1 })
    window.dispatchEvent(new Event('blur'))
    moveTo({ x: 200, y: 100, buttons: 1 })
    up({ x: 200, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(only('orbit')).toHaveLength(1)
    expect(names()).not.toContain('select')
  })

  it('a pointerdown for a pointer still tracked (its up was lost) starts over instead of sticking', () => {
    attach({ dragSlop: 4, doubleTapMs: 300 })
    down({ x: 100, y: 100 })
    moveTo({ x: 150, y: 100, buttons: 1 })
    down({ x: 300, y: 300 })
    up({ x: 300, y: 300 })
    vi.advanceTimersByTime(300)
    expect(calls[calls.length - 1]).toEqual(['select', 300, 300])
  })

  it('releases the pointer capture when the gesture ends, and on detach', () => {
    const detach = attach()
    const release = vi.spyOn(el, 'releasePointerCapture')
    tap(5, 5)
    expect(release).toHaveBeenCalledWith(1)
    release.mockClear()
    down({ id: 2, x: 9, y: 9 })
    detach()
    expect(release).toHaveBeenCalledWith(2)
  })
})

describe('Wheel-Moves-Forward-And-Back: scrolling up moves forward, scrolling down moves back, and the page never scrolls', () => {
  const wheel = (deltaY: number, init: WheelEventInit = {}) => {
    const e = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, ...init })
    // happy-dom's WheelEvent drops the modifier flags, which a browser's carries.
    if (init.ctrlKey) Object.defineProperty(e, 'ctrlKey', { value: true })
    el.dispatchEvent(e)
    return e
  }

  it('moves forward for a wheel up and back for a wheel down, by the delta in CSS pixels', () => {
    attach({ wheelSpeed: 0.2 })
    wheel(-100)
    wheel(50)
    expect(calls[0][0]).toBe('move')
    expect(calls[0][1]).toBeCloseTo(20, 9)
    expect(calls[0].slice(2)).toEqual([0, 0])
    expect(calls[1][1]).toBeCloseTo(-10, 9)
  })

  it('stops the page scrolling or zooming under the element', () => {
    attach()
    expect(wheel(100).defaultPrevented).toBe(true)
    expect(wheel(100, { ctrlKey: true }).defaultPrevented).toBe(true)
  })

  it('reads a line delta as 16 px and a page delta as the element height, so the notch size does not depend on the mouse driver', () => {
    attach({ wheelSpeed: 1 })
    Object.defineProperty(el, 'clientHeight', { value: 500, configurable: true })
    wheel(-3, { deltaMode: 1 })
    wheel(-1, { deltaMode: 2 })
    expect(calls[0][1]).toBeCloseTo(48, 9)
    expect(calls[1][1]).toBeCloseTo(500, 9)
  })

  it('a sideways delta slides the camera right by the same speed, and a leftward one slides left', () => {
    attach({ wheelSpeed: 0.2 })
    wheel(0, { deltaX: 100 })
    wheel(0, { deltaX: -50 })
    expect(calls[0][1]).toBeCloseTo(0, 9)
    expect(calls[0][2]).toBeCloseTo(20, 9)
    expect(calls[0][3]).toBeCloseTo(0, 9)
    expect(calls[1][2]).toBeCloseTo(-10, 9)
  })

  it('a diagonal scroll is one move, forward and sideways together', () => {
    attach({ wheelSpeed: 0.2 })
    wheel(-100, { deltaX: 100 })
    expect(calls).toHaveLength(1)
    expect(calls[0][1]).toBeCloseTo(20, 9)
    expect(calls[0][2]).toBeCloseTo(20, 9)
  })

  it('a trackpad pinch, which arrives as a wheel with ctrl, moves five times as far, and a plain wheel does not', () => {
    attach({ wheelSpeed: 1 })
    wheel(-10, { ctrlKey: true })
    wheel(-10)
    expect(calls[0][1]).toBeCloseTo(50, 9)
    expect(calls[1][1]).toBeCloseTo(10, 9)
  })

  it('the ctrl scale applies to the pinch only, not to a sideways delta', () => {
    attach({ wheelSpeed: 1 })
    wheel(-10, { ctrlKey: true, deltaX: 10 })
    expect(calls[0][1]).toBeCloseTo(50, 9)
    expect(calls[0][2]).toBeCloseTo(10, 9)
  })

  it('adds to a drag in progress without ending it', () => {
    attach({ dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 150, y: 100, buttons: 1 })
    wheel(-100)
    moveTo({ x: 160, y: 100, buttons: 1 })
    expect(names()).toEqual(['orbit', 'move', 'orbit'])
  })
})

describe('Keys-Move-While-Held: direction keys move the camera each tick while the graph has focus, and never while typing', () => {
  const key = (type: 'keydown' | 'keyup', code: string, init: KeyboardEventInit = {}, target: EventTarget = el) => {
    const e = new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(e)
    return e
  }
  const press = (code: string, init: KeyboardEventInit = {}, target: EventTarget = el) => key('keydown', code, init, target)
  const lift = (code: string) => key('keyup', code)

  it('moves by speed times the tick, forward on W and the up arrow, back on S and the down arrow', () => {
    const detach = attach({ moveSpeed: 100 })
    press('KeyW')
    expect(detach.tick(100)).toBe(true)
    expect(calls).toEqual([['move', 10, 0, 0]])
    lift('KeyW')
    calls = []
    press('ArrowDown')
    detach.tick(50)
    expect(calls).toEqual([['move', -5, 0, 0]])
    lift('ArrowDown')
    calls = []
    press('ArrowUp')
    detach.tick(100)
    expect(calls).toEqual([['move', 10, 0, 0]])
  })

  it('A and the left arrow move left, D and the right arrow move right', () => {
    const detach = attach({ moveSpeed: 100 })
    press('KeyA')
    detach.tick(100)
    lift('KeyA')
    press('KeyD')
    detach.tick(100)
    lift('KeyD')
    press('ArrowLeft')
    detach.tick(100)
    lift('ArrowLeft')
    press('ArrowRight')
    detach.tick(100)
    expect(calls).toEqual([['move', 0, -10, 0], ['move', 0, 10, 0], ['move', 0, -10, 0], ['move', 0, 10, 0]])
  })

  it('opposite keys cancel, and a diagonal is no faster than a straight line', () => {
    const detach = attach({ moveSpeed: 100 })
    press('KeyW')
    press('KeyS')
    detach.tick(100)
    expect(calls).toEqual([])
    lift('KeyS')
    press('KeyD')
    detach.tick(100)
    const [, f, r] = calls[0]
    expect(Math.hypot(f, r)).toBeCloseTo(10, 9)
    expect(f).toBeCloseTo(r, 9)
  })

  it('two keys for one direction count once', () => {
    const detach = attach({ moveSpeed: 100 })
    press('KeyW')
    press('ArrowUp')
    detach.tick(100)
    expect(calls).toEqual([['move', 10, 0, 0]])
  })

  it('announces the first key down and, once a tick has used the last key, that none is held; not on a repeat', () => {
    const keysHeld = vi.fn()
    const detach = attach({}, { keysHeld })
    press('KeyW')
    press('KeyW', { repeat: true })
    press('KeyD')
    expect(keysHeld.mock.calls).toEqual([[true]])
    lift('KeyW')
    expect(keysHeld.mock.calls).toEqual([[true]])
    lift('KeyD')
    // Both were pressed since the last tick, so the tick that uses them is the one that reports.
    expect(keysHeld.mock.calls).toEqual([[true]])
    detach.tick(16)
    expect(keysHeld.mock.calls).toEqual([[true], [false]])
  })

  it('tick returns false and emits nothing when no key is down', () => {
    const detach = attach()
    expect(detach.tick(16)).toBe(false)
    press('KeyW')
    lift('KeyW')
    detach.tick(16)
    calls = []
    expect(detach.tick(16)).toBe(false)
    expect(calls).toEqual([])
  })

  it('a key pressed and released between two ticks still moves for one tick', () => {
    const detach = attach({ moveSpeed: 100 })
    press('KeyW')
    lift('KeyW')
    expect(detach.tick(16)).toBe(false)
    expect(calls).toEqual([['move', 1.6, 0, 0]])
  })

  it('caps a long tick, so a stalled tab does not throw the camera across the graph', () => {
    const detach = attach({ moveSpeed: 100 })
    press('KeyW')
    detach.tick(5000)
    expect(calls[0][1]).toBeCloseTo(10, 9)
  })

  it('does nothing for an event aimed at the page, where the graph does not have focus', () => {
    const detach = attach()
    press('KeyW', {}, document.body)
    detach.tick(100)
    expect(calls).toEqual([])
  })

  it.each(['input', 'textarea', 'select'])('does nothing while the target is a %s inside the element', tag => {
    const detach = attach()
    const field = document.createElement(tag)
    el.appendChild(field)
    const e = press('KeyW', {}, field)
    detach.tick(100)
    expect(calls).toEqual([])
    expect(e.defaultPrevented).toBe(false)
  })

  it('does nothing while the target is editable text inside the element', () => {
    const detach = attach()
    const div = document.createElement('div')
    div.setAttribute('contenteditable', 'true')
    el.appendChild(div)
    press('KeyD', {}, div)
    detach.tick(100)
    expect(calls).toEqual([])
  })

  it.each([{ ctrlKey: true }, { metaKey: true }, { altKey: true }])('leaves browser shortcuts alone (%o)', mod => {
    const detach = attach()
    const e = press('KeyW', mod)
    detach.tick(100)
    expect(calls).toEqual([])
    expect(e.defaultPrevented).toBe(false)
  })

  it('stops the page scrolling on a handled key and leaves other keys alone', () => {
    attach()
    expect(press('ArrowDown').defaultPrevented).toBe(true)
    expect(press('KeyX').defaultPrevented).toBe(false)
    expect(press('Tab').defaultPrevented).toBe(false)
  })

  it('lets go of every key when the element loses focus, so none stays stuck', () => {
    const keysHeld = vi.fn()
    const detach = attach({}, { keysHeld })
    press('KeyW')
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    expect(keysHeld.mock.calls).toEqual([[true], [false]])
    expect(detach.tick(100)).toBe(false)
    expect(calls).toEqual([])
  })

  it('lets go of every key when the window loses focus', () => {
    const detach = attach()
    press('KeyW')
    window.dispatchEvent(new Event('blur'))
    expect(detach.tick(100)).toBe(false)
  })

  it('a focus move between things inside the element keeps the keys', () => {
    const detach = attach({ moveSpeed: 100 })
    const inner = document.createElement('button')
    el.appendChild(inner)
    press('KeyW')
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: inner }))
    expect(detach.tick(100)).toBe(true)
  })

  it('a key released after the element lost focus changes nothing', () => {
    const keysHeld = vi.fn()
    attach({}, { keysHeld })
    press('KeyW')
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    lift('KeyW')
    expect(keysHeld.mock.calls).toEqual([[true], [false]])
  })

  it('detach clears the keys and stops listening', () => {
    const detach = attach({ moveSpeed: 100 })
    press('KeyW')
    detach()
    expect(detach.tick(100)).toBe(false)
    press('KeyW')
    expect(detach.tick(100)).toBe(false)
    expect(calls).toEqual([])
  })
})

describe('Lost-Up-Never-Blocks-Input: a pointer whose up never arrived is dropped by the next press, move or menu, and cannot hold the element hostage', () => {
  const touch = (id: number, x: number, y: number, primary = true) => ({ id, type: 'touch' as const, x, y, buttons: 1, primary })

  it('a new primary finger with a new id drops a finger whose up was lost, so a one-finger drag turns the graph instead of pinching', () => {
    attach({ orbitSpeed: 0.01, touchSlop: 10, doubleTapMs: 300, longPressMs: 500 })
    down(touch(2, 100, 100))
    // Chromium gives the next touch a new id, so the id was never reused and its up never came.
    down(touch(3, 200, 200))
    moveTo(touch(3, 260, 200))
    expect(names()).toEqual(['orbit'])
    up({ id: 3, type: 'touch', x: 260, y: 200 })
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['orbit'])
    tap(300, 300, 'touch', 4)
    vi.advanceTimersByTime(300)
    expect(calls[calls.length - 1]).toEqual(['select', 300, 300])
  })

  it('drops the lost finger long press too, so it cannot copy later', () => {
    attach({ longPressMs: 500 })
    down(touch(2, 100, 100))
    down(touch(3, 300, 300))
    up({ id: 3, type: 'touch', x: 300, y: 300 })
    vi.advanceTimersByTime(2000)
    expect(names()).not.toContain('copy')
  })

  it('a finger that is not primary still joins the one before it', () => {
    attach({ pinchSpeed: 1 })
    down(touch(5, 100, 100))
    down(touch(6, 200, 100, false))
    moveTo(touch(6, 250, 100, false))
    expect(names()).toEqual(['move'])
  })

  it('a mouse that lost its up and then moves with no button down ends the press with no tap, and hovers again', () => {
    recordHover = true
    attach({ dragSlop: 4, doubleTapMs: 300 })
    down({ x: 100, y: 100, buttons: 1 })
    moveTo({ x: 150, y: 100, buttons: 1 })
    moveTo({ x: 200, y: 100, buttons: 0 })
    moveTo({ x: 250, y: 100, buttons: 0 })
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual(['orbit', 'hover', 'hover'])
    expect(names()).not.toContain('select')
  })

  it('a still press whose up was lost is not a tap either, for a pen as for a mouse', () => {
    attach({ dragSlop: 4, doubleTapMs: 300 })
    down({ type: 'pen', x: 100, y: 100, buttons: 1 })
    moveTo({ type: 'pen', x: 101, y: 100, buttons: 0 })
    vi.advanceTimersByTime(1000)
    expect(calls).toEqual([])
    // The element is free again.
    down({ type: 'pen', x: 100, y: 100, buttons: 1 })
    moveTo({ type: 'pen', x: 150, y: 100, buttons: 1 })
    expect(names()).toEqual(['orbit'])
  })

  it('a finger moving with a zero buttons field does not end its gesture', () => {
    attach({ touchSlop: 10 })
    down(touch(1, 100, 100))
    moveTo({ id: 1, type: 'touch', x: 150, y: 100, buttons: 0 })
    moveTo({ id: 1, type: 'touch', x: 170, y: 100, buttons: 0 })
    expect(names()).toEqual(['orbit', 'orbit'])
  })

  it('a macOS ctrl-click gives the context intent only, and never a select after it', () => {
    const context = vi.fn(() => true)
    attach({ doubleTapMs: 300 }, { context })
    down({ x: 100, y: 100, buttons: 1 })
    el.dispatchEvent(new MouseEvent('contextmenu', { clientX: 100, clientY: 100, bubbles: true, cancelable: true }))
    up({ x: 100, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(context).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([])
  })
})

describe('Release-Outside-Is-Not-A-Tap, and a second tap on nothing is not a double', () => {
  it('a press at the edge released just outside the element, inside the slop, selects nothing', () => {
    attach({ dragSlop: 4, doubleTapMs: 300 })
    down({ x: 798, y: 100 })
    up({ x: 801, y: 100 })
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual([])
  })

  it('the same release heard only by the window selects nothing either', () => {
    attach({ touchSlop: 10, doubleTapMs: 300 })
    down(finger(1, 100, 597))
    up({ id: 1, type: 'touch', x: 100, y: 603 }, document.body)
    vi.advanceTimersByTime(1000)
    expect(names()).toEqual([])
  })

  it('a release on the very edge still taps', () => {
    attach({ dragSlop: 4, doubleTapMs: 300 })
    down({ x: 798, y: 100 })
    up({ x: 800, y: 100 })
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['select'])
  })

  it('a second tap within the slop but on empty space flushes the first select, then selects the background at once', () => {
    attach({ doubleTapMs: 300, doubleTapSlop: 24 }, { isTarget: (x) => x < 103 })
    tap(100, 100, 'touch')
    vi.advanceTimersByTime(100)
    tap(110, 108, 'touch')
    expect(calls).toEqual([['select', 100, 100], ['select', 110, 108]])
    vi.advanceTimersByTime(2000)
    expect(calls).toHaveLength(2)
  })
})

describe('Tick-Contract: a component that ticks while keys are held never sees movement from a key it was not told about', () => {
  const key = (type: 'keydown' | 'keyup', code: string) => el.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }))

  it('W down, W up, D down, then a tick moves right only', () => {
    const detach = attach({ moveSpeed: 100 })
    key('keydown', 'KeyW')
    key('keyup', 'KeyW')
    key('keydown', 'KeyD')
    detach.tick(100)
    expect(calls).toEqual([['move', 0, 10, 0]])
  })

  it('keeps reporting held until a tick has used a key that was pressed and released between ticks', () => {
    const keysHeld = vi.fn()
    const detach = attach({ moveSpeed: 100 }, { keysHeld })
    key('keydown', 'KeyW')
    key('keyup', 'KeyW')
    expect(keysHeld.mock.calls).toEqual([[true]])
    expect(detach.tick(100)).toBe(false)
    expect(calls).toEqual([['move', 10, 0, 0]])
    expect(keysHeld.mock.calls).toEqual([[true], [false]])
  })

  it('reports not held at once when the key was already used by a tick before it came up', () => {
    const keysHeld = vi.fn()
    const detach = attach({}, { keysHeld })
    key('keydown', 'KeyW')
    detach.tick(16)
    key('keyup', 'KeyW')
    expect(keysHeld.mock.calls).toEqual([[true], [false]])
  })

  it('does not report held a second time when a key goes down while the first report is still standing', () => {
    const keysHeld = vi.fn()
    attach({}, { keysHeld })
    key('keydown', 'KeyW')
    key('keyup', 'KeyW')
    key('keydown', 'KeyD')
    expect(keysHeld.mock.calls).toEqual([[true]])
  })
})

describe('Meta-Frees-The-Keys: macOS sends no keyup for a key while Cmd is held, so a Cmd press clears them', () => {
  const key = (type: 'keydown' | 'keyup', code: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true, ...init })
    el.dispatchEvent(e)
    return e
  }

  it.each(['MetaLeft', 'MetaRight'])('%s going down lets go of every held key', code => {
    const keysHeld = vi.fn()
    const detach = attach({ moveSpeed: 100 }, { keysHeld })
    key('keydown', 'KeyW')
    key('keydown', 'KeyD')
    key('keydown', code, { metaKey: true })
    expect(keysHeld.mock.calls).toEqual([[true], [false]])
    expect(detach.tick(100)).toBe(false)
    expect(calls).toEqual([])
  })

  it('Meta coming up clears them too, and neither Meta event is kept from the browser', () => {
    const keysHeld = vi.fn()
    attach({}, { keysHeld })
    key('keydown', 'KeyW')
    expect(key('keyup', 'MetaLeft').defaultPrevented).toBe(false)
    expect(keysHeld.mock.calls).toEqual([[true], [false]])
    expect(key('keydown', 'MetaRight', { metaKey: true }).defaultPrevented).toBe(false)
  })
})

describe('Guards: each behaviour a mutation of the code once left unwatched', () => {
  const touch = (x: number, y: number) => ({ id: 1, type: 'touch' as const, x, y, buttons: 1 })

  it('a pointercancel stops the long press, so it cannot copy early in the next press', () => {
    attach({ longPressMs: 500 })
    down(touch(100, 100))
    vi.advanceTimersByTime(100)
    cancel({ id: 1, type: 'touch', x: 100, y: 100 })
    vi.advanceTimersByTime(100)
    down(touch(300, 300))
    // The first press would copy now, at its own point, half a second after it began.
    vi.advanceTimersByTime(300)
    expect(calls).toEqual([])
    vi.advanceTimersByTime(200)
    expect(calls).toEqual([['copy', 300, 300]])
  })

  it('a long press copies at the point the finger has reached, not where it first landed', () => {
    attach({ longPressMs: 500, touchSlop: 10 })
    down(touch(100, 100))
    moveTo(touch(104, 103))
    vi.advanceTimersByTime(500)
    expect(calls).toEqual([['copy', 104, 103]])
  })

  it('detach removes every listener it added, on the element and on the window', () => {
    const added: Array<[EventTarget, string, unknown]> = []
    const removed: Array<[EventTarget, string, unknown]> = []
    const patch = (target: EventTarget) => {
      const add = target.addEventListener.bind(target)
      const remove = target.removeEventListener.bind(target)
      vi.spyOn(target, 'addEventListener').mockImplementation((t: string, l: unknown, o?: unknown) => { added.push([target, t, l]); add(t, l as EventListener, o as AddEventListenerOptions) })
      vi.spyOn(target, 'removeEventListener').mockImplementation((t: string, l: unknown, o?: unknown) => { removed.push([target, t, l]); remove(t, l as EventListener, o as EventListenerOptions) })
    }
    patch(el)
    patch(window)
    const detach = attach()
    expect(added.length).toBeGreaterThan(8)
    expect(added.some(([target]) => target === window)).toBe(true)
    detach()
    for (const a of added) expect(removed.some(r => r[0] === a[0] && r[1] === a[1] && r[2] === a[2]), `${a[1]} left attached`).toBe(true)
    vi.restoreAllMocks()
  })

  it('reports no hover for another pointer while a press is being tracked', () => {
    recordHover = true
    attach({ dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ id: 9, type: 'pen', x: 300, y: 300 })
    expect(names()).toEqual([])
  })

  it('a mouse lift does not open the window in which a menu is taken for a touch long press', () => {
    const context = vi.fn(() => true)
    attach({ doubleTapMs: 300 }, { context })
    tap(100, 100)
    vi.advanceTimersByTime(100)
    el.dispatchEvent(new MouseEvent('contextmenu', { clientX: 100, clientY: 100, bubbles: true, cancelable: true }))
    expect(context).toHaveBeenCalledTimes(1)
  })

  it('a negative or non-finite tick moves nothing', () => {
    const detach = attach({ moveSpeed: 100 })
    el.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true, cancelable: true }))
    detach.tick(-50)
    detach.tick(NaN)
    expect(calls).toEqual([])
    detach.tick(100)
    expect(calls).toEqual([['move', 10, 0, 0]])
  })
})

describe('Defaults-And-Setoptions: tuned defaults, a double-click reach that depends on the pointer, and options the component can change on resize', () => {
  const touchTap = (x: number, y: number) => tap(x, y, 'touch')

  it('uses the tuned speeds when none are given', () => {
    const detach = attach()
    down({ x: 100, y: 100 })
    moveTo({ x: 200, y: 100, buttons: 1 })
    expect(calls[0]).toEqual(['orbit', expect.closeTo(100 * (2 * Math.PI) / 600, 9), expect.closeTo(0, 9)])
    moveTo({ x: 300, y: 100, buttons: 1, shift: true })
    expect(calls[1]).toEqual(['look', expect.closeTo(-100 * 0.0018, 9), expect.closeTo(0, 9)])
    up({ x: 300, y: 100 })
    calls = []
    el.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true, cancelable: true }))
    detach.tick(100)
    expect(calls[0][1]).toBeCloseTo(6, 9)
    calls = []
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }))
    expect(calls[0][1]).toBeCloseTo(10, 9)
    calls = []
    down({ id: 1, type: 'touch', x: 100, y: 200, buttons: 1, primary: true })
    down({ id: 2, type: 'touch', x: 200, y: 200, buttons: 1, primary: false })
    moveTo({ id: 2, type: 'touch', x: 300, y: 200, buttons: 1, primary: false })
    expect(calls[0][1]).toBeCloseTo(100 * 0.4, 9)
  })

  it('a finger double tap reaches 32 px, and no further', () => {
    attach({ doubleTapMs: 300 })
    touchTap(100, 100)
    touchTap(100 + 31, 100)
    expect(names()).toEqual(['activate'])
    calls = []
    touchTap(100, 300)
    touchTap(100 + 34, 300)
    expect(names()).toEqual(['select'])
  })

  it('a mouse or pen double click reaches only 8 px, and no further', () => {
    attach({ doubleTapMs: 300 })
    tap(100, 100)
    tap(107, 100)
    expect(names()).toEqual(['activate'])
    calls = []
    tap(100, 300, 'pen')
    tap(110, 300, 'pen')
    expect(names()).toEqual(['select'])
  })

  it('the reach for a mouse is its own option, apart from the finger one', () => {
    attach({ doubleTapMs: 300, doubleClickSlop: 20, doubleTapSlop: 10 })
    tap(100, 100)
    tap(115, 100)
    expect(names()).toEqual(['activate'])
    calls = []
    touchTap(100, 300)
    touchTap(115, 300)
    expect(names()).toEqual(['select'])
  })

  it('setOptions changes the speeds for the next event, and leaves what it does not name', () => {
    const detach = attach({ orbitSpeed: 0.01, dragSlop: 4 })
    detach.setOptions({ orbitSpeed: 0.02, moveSpeed: 200 })
    down({ x: 100, y: 100 })
    moveTo({ x: 110, y: 100, buttons: 1 })
    expect(calls[0][1]).toBeCloseTo(0.2, 9)
    el.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true, cancelable: true }))
    detach.tick(100)
    expect(calls[1][1]).toBeCloseTo(20, 9)
    // dragSlop was not named, so it is still 4: the next press is a tap under 4 px.
    detach.setOptions({ orbitSpeed: undefined })
    calls = []
    up({ x: 110, y: 100 })
    down({ x: 100, y: 100 })
    moveTo({ x: 110, y: 100, buttons: 1 })
    expect(calls[0][1]).toBeCloseTo(0.2, 9)
  })

  it('speedsFor turns the camera into pixels-to-angle and pixels-to-distance', () => {
    // 600 px tall at 60 degrees: focal = 300 / tan(30 degrees).
    const focal = 300 / Math.tan(Math.PI / 6)
    const s = speedsFor(600, 60, 150)
    expect(s.lookSpeed).toBeCloseTo(1 / focal, 12)
    expect(s.slideSpeed).toBeCloseTo(150 / focal, 12)
    // As the old orbit controls turned: a drag the height of the view is a full turn.
    expect(s.orbitSpeed).toBeCloseTo((2 * Math.PI) / 600, 12)
  })

  it('speedsFor makes zoom cover the same share of the way to the words at any depth and view size', () => {
    // One wheel notch (100 px) closes a quarter of the depth; a pinch spread of a quarter of the
    // view's height closes half of it. Fixed speeds left a far graph barely moving.
    for (const [height, depth] of [[600, 150], [660, 600], [1200, 2000]] as const) {
      const s = speedsFor(height, 60, depth)
      expect(100 * s.wheelSpeed / depth, `wheel ${height} ${depth}`).toBeCloseTo(0.25, 9)
      expect((height / 4) * s.pinchSpeed / depth, `pinch ${height} ${depth}`).toBeCloseTo(0.5, 9)
    }
  })

  it('speedsFor falls back to fixed speeds when the camera gives nothing usable', () => {
    for (const bad of [[0, 60, 150], [600, 0, 150], [600, 60, 0], [NaN, 60, 150], [600, 60, -3], [600, 180, 150]] as const) {
      expect(speedsFor(...bad), String(bad)).toEqual({ lookSpeed: 0.0018, slideSpeed: 0.2, orbitSpeed: (2 * Math.PI) / 600, wheelSpeed: 0.1, pinchSpeed: 0.4 })
    }
  })
})

describe('Dead-Zone: a pinch does not drift sideways and a slide does not creep forward', () => {
  const two = (opts: InputOptions = {}) => {
    attach({ pinchSpeed: 1, slideSpeed: 1, ...opts })
    down(finger(1, 100, 200))
    down(finger(2, 200, 200))
  }

  it('a spread change under the dead zone moves nothing, and keeps adding up until it passes', () => {
    two()
    moveTo(finger(2, 201.5, 200))
    expect(calls).toEqual([])
    moveTo(finger(2, 203, 200))
    // The 3 px is spread over two moves of 1.5, neither past 2; together they pass and are all paid.
    expect(only('move').length).toBeGreaterThan(0)
    expect(sum('move', 1)).toBeCloseTo(3, 9)
  })

  it('a symmetric pinch of 40 px with a 1 px wobble of the fingers in y moves forward, with no net sideways drift and no creep up', () => {
    two()
    moveTo(finger(2, 220, 200.5))
    moveTo(finger(1, 80, 200.5))
    expect(sum('move', 1)).toBeCloseTo(40, 1)
    expect(sum('move', 2)).toBeCloseTo(0, 9)
    expect(sum('move', 3)).toBeCloseTo(0, 9)
  })

  it('a slide of 40 px made a finger at a time, with a 1 px change of spread in the end, slides only', () => {
    two()
    // Each finger moves 10 px down in turn, so the spread wobbles by about half a pixel in between.
    for (const y of [210, 220, 230, 240]) {
      moveTo(finger(1, 100, y))
      moveTo(finger(2, y === 240 ? 201 : 200, y))
    }
    expect(sum('move', 1)).toBeCloseTo(0, 9)
    expect(sum('move', 3)).toBeCloseTo(40, 9)
  })

  it('a slow slide sideways, under the dead zone at every step, is held back and then paid in full', () => {
    two()
    moveTo(finger(1, 101, 200))
    expect(calls).toEqual([])
    moveTo(finger(2, 201, 200))
    expect(calls).toEqual([])
    moveTo(finger(1, 102, 200))
    moveTo(finger(2, 202, 200))
    // The midpoint has moved 2 px in all: now it counts, and the camera slides left by all of it.
    expect(sum('move', 2)).toBeCloseTo(-2, 9)
    expect(sum('move', 1)).toBeCloseTo(0, 9)
  })

  it('an axis under the dead zone sends nothing even when another axis moves in the same event, and is not paid twice later', () => {
    attach({ pinchSpeed: 1, slideSpeed: 1 })
    down(finger(1, 100, 200))
    down(finger(2, 100, 300))
    // The second finger pulls away 40 px down and drifts 1 px right: the midpoint moves 0.5 px sideways.
    moveTo(finger(2, 101, 340))
    expect(only('move')[0][1]).toBeCloseTo(40, 1)
    expect(only('move')[0][2]).toBeCloseTo(0, 9)
    // The first finger drifts too, which takes the midpoint's sideways move to 2 px from where it was paid.
    moveTo(finger(1, 103, 200))
    expect(sum('move', 2)).toBeCloseTo(-2, 9)
  })

  it('a change of exactly the dead zone passes', () => {
    two({ deadZone: 2 })
    moveTo(finger(2, 202, 200))
    expect(sum('move', 1)).toBeCloseTo(2, 9)
  })

  it('the dead zone is an option', () => {
    two({ deadZone: 10 })
    moveTo(finger(2, 208, 200))
    expect(calls).toEqual([])
    moveTo(finger(2, 215, 200))
    expect(sum('move', 1)).toBeCloseTo(15, 9)
  })
})

describe('Shift-Arrows-Look: with Shift held, the arrow keys turn and tilt the camera; plain arrows and W A S D still move', () => {
  const key = (type: 'keydown' | 'keyup', code: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true, ...init })
    el.dispatchEvent(e)
    return e
  }
  const shiftDown = () => key('keydown', 'ShiftLeft', { shiftKey: true })
  const shiftUp = () => key('keyup', 'ShiftLeft', { shiftKey: false })

  it.each([
    ['ArrowLeft', -0.12, 0],
    ['ArrowRight', 0.12, 0],
    ['ArrowUp', 0, 0.12],
    ['ArrowDown', 0, -0.12],
  ])('Shift and %s look by 1.2 radians a second, applied in the tick, and do not move', (code, dYaw, dPitch) => {
    const detach = attach()
    shiftDown()
    key('keydown', code, { shiftKey: true })
    expect(calls).toEqual([])
    expect(detach.tick(100)).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('look')
    expect(calls[0][1]).toBeCloseTo(dYaw, 9)
    expect(calls[0][2]).toBeCloseTo(dPitch, 9)
  })

  it('the speed is an option', () => {
    const detach = attach({ keyLookSpeed: 2 })
    shiftDown()
    key('keydown', 'ArrowRight', { shiftKey: true })
    detach.tick(500)
    // dt is capped at 100 ms.
    expect(calls[0][1]).toBeCloseTo(0.2, 9)
  })

  it('two arrows look on both axes, and opposite ones cancel', () => {
    const detach = attach()
    shiftDown()
    key('keydown', 'ArrowLeft', { shiftKey: true })
    key('keydown', 'ArrowUp', { shiftKey: true })
    detach.tick(100)
    expect(calls[0][1]).toBeCloseTo(-0.12, 9)
    expect(calls[0][2]).toBeCloseTo(0.12, 9)
    calls = []
    key('keydown', 'ArrowRight', { shiftKey: true })
    detach.tick(100)
    expect(calls).toHaveLength(1)
    expect(calls[0][1]).toBeCloseTo(0, 9)
    expect(calls[0][2]).toBeCloseTo(0.12, 9)
  })

  it('W A S D still move with Shift held', () => {
    const detach = attach({ moveSpeed: 100 })
    shiftDown()
    key('keydown', 'KeyW', { shiftKey: true })
    detach.tick(100)
    expect(calls).toEqual([['move', 10, 0, 0]])
  })

  it('a plain arrow still moves, so the keys that move are unchanged without Shift', () => {
    const detach = attach({ moveSpeed: 100 })
    key('keydown', 'ArrowUp')
    detach.tick(100)
    expect(calls).toEqual([['move', 10, 0, 0]])
  })

  it('W and Shift with an arrow in the same tick move and look together', () => {
    const detach = attach({ moveSpeed: 100 })
    shiftDown()
    key('keydown', 'KeyW', { shiftKey: true })
    key('keydown', 'ArrowRight', { shiftKey: true })
    detach.tick(100)
    expect(names().sort()).toEqual(['look', 'move'])
  })

  it('pressing and releasing Shift mid-hold switches the held arrow between moving and looking', () => {
    const detach = attach({ moveSpeed: 100 })
    key('keydown', 'ArrowUp')
    detach.tick(100)
    expect(names()).toEqual(['move'])
    shiftDown()
    detach.tick(100)
    expect(names()).toEqual(['move', 'look'])
    shiftUp()
    detach.tick(100)
    expect(names()).toEqual(['move', 'look', 'move'])
  })

  it('Shift alone reports no held key and moves nothing', () => {
    const keysHeld = vi.fn()
    const detach = attach({}, { keysHeld })
    shiftDown()
    expect(keysHeld).not.toHaveBeenCalled()
    expect(detach.tick(100)).toBe(false)
    expect(calls).toEqual([])
  })

  it('an arrow pressed with Shift and released in the same frame still looks for one tick', () => {
    const detach = attach()
    shiftDown()
    key('keydown', 'ArrowLeft', { shiftKey: true })
    key('keyup', 'ArrowLeft', { shiftKey: true })
    detach.tick(16)
    expect(calls[0][0]).toBe('look')
  })

  it('losing focus lets go of Shift as well as the keys, so the next arrow moves', () => {
    const detach = attach({ moveSpeed: 100 })
    shiftDown()
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    key('keydown', 'ArrowUp')
    detach.tick(100)
    expect(calls).toEqual([['move', 10, 0, 0]])
  })

  it('a window blur lets go of Shift too', () => {
    const detach = attach({ moveSpeed: 100 })
    shiftDown()
    window.dispatchEvent(new Event('blur'))
    key('keydown', 'ArrowUp')
    detach.tick(100)
    expect(names()).toEqual(['move'])
  })

  it('Cmd lets go of Shift with the other keys', () => {
    const detach = attach({ moveSpeed: 100 })
    shiftDown()
    key('keydown', 'MetaLeft', { metaKey: true })
    key('keydown', 'ArrowUp')
    detach.tick(100)
    expect(names()).toEqual(['move'])
  })
})

// Rule: while a tap waits out the double-click window, the component is told
// where, so it can draw the pressed ring; the wait ends before the tap's intent.
describe('Tap-Wait-Shows: the wait for a double is reported when it starts and when it ends', () => {
  const waits = () => calls.filter(c => c[0] === 'tapWait')
  const extra = { tapWait: (at: { x: number; y: number } | null) => { calls.push(at ? ['tapWait', at.x, at.y] : ['tapWait']) } }

  it('reports the point when a tap starts waiting, and the end just before its select', () => {
    placeAt(10, 20)
    attach({ doubleTapMs: 300 }, extra)
    tap(110, 220)
    expect(calls).toEqual([['tapWait', 100, 200]])
    vi.advanceTimersByTime(300)
    expect(calls).toEqual([['tapWait', 100, 200], ['tapWait'], ['select', 100, 200]])
  })

  it('ends the wait just before the activate of a double', () => {
    attach({ doubleTapMs: 300 }, extra)
    tap(100, 100)
    tap(102, 101)
    expect(names()).toEqual(['tapWait', 'tapWait', 'activate'])
  })

  it('ends the first wait before a far second tap flushes its select, then waits on the second', () => {
    attach({ doubleTapMs: 300 }, extra)
    tap(100, 100)
    tap(400, 400)
    expect(calls).toEqual([['tapWait', 100, 100], ['tapWait'], ['select', 100, 100], ['tapWait', 400, 400]])
  })

  it('reports no wait for a tap on empty space, which selects at once', () => {
    attach({ doubleTapMs: 300 }, { ...extra, isTarget: () => false })
    tap(100, 100)
    expect(waits()).toEqual([])
    expect(names()).toEqual(['select'])
  })
})
