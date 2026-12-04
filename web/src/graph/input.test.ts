import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { attachInput, type InputHandlers, type InputOptions } from './input'

// Synthetic events for happy-dom. Coordinates are client coordinates; the element
// sits at the origin unless a test moves it.
let el: HTMLElement
let calls: Array<[string, ...number[]]>

function recorder(extra: Partial<InputHandlers> = {}): InputHandlers {
  const log = (name: string) => (...args: number[]) => { calls.push([name, ...args]) }
  return {
    look: log('look'), move: log('move'), hover: log('hover'), hoverEnd: log('hoverEnd'),
    select: log('select'), activate: log('activate'), copy: log('copy'),
    ...extra,
  }
}
const names = () => calls.map(c => c[0])
const only = (name: string) => calls.filter(c => c[0] === name)

type PointerInit = { id?: number; type?: 'mouse' | 'touch' | 'pen'; x: number; y: number; button?: number; buttons?: number }
function pointer(type: string, target: EventTarget, init: PointerInit) {
  const pointerType = init.type ?? 'mouse'
  const e = new PointerEvent(type, {
    pointerId: init.id ?? 1, pointerType, clientX: init.x, clientY: init.y, bubbles: true, cancelable: true,
    button: init.button ?? 0, buttons: init.buttons ?? 0, isPrimary: true,
  })
  target.dispatchEvent(e)
  return e
}
const down = (init: PointerInit, target: EventTarget = el) => pointer('pointerdown', target, { buttons: 1, ...init })
const moveTo = (init: PointerInit, target: EventTarget = el) => pointer('pointermove', target, init)
const up = (init: PointerInit, target: EventTarget = el) => pointer('pointerup', target, { buttons: 0, ...init })
const cancel = (init: PointerInit, target: EventTarget = el) => pointer('pointercancel', target, { buttons: 0, ...init })

function attach(options: InputOptions = {}, extra: Partial<InputHandlers> = {}) {
  return attachInput(el, recorder(extra), options)
}

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = ''
  el = document.createElement('div')
  el.tabIndex = 0
  document.body.appendChild(el)
  calls = []
})
afterEach(() => { vi.useRealTimers() })

describe('Drag-Looks-Around: a press that moves past the slop turns the camera by the distance travelled, and never selects', () => {
  it('turns by the distance dragged, in radians per CSS pixel', () => {
    attach({ lookSpeed: 0.01, dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 110, y: 100, buttons: 1 })
    // Dragging the world right turns the camera left (negative yaw); dragging down looks up.
    expect(only('look')).toHaveLength(1)
    expect(only('look')[0][1]).toBeCloseTo(-0.1, 12)
    expect(only('look')[0][2]).toBeCloseTo(0, 12)
    moveTo({ x: 110, y: 120, buttons: 1 })
    expect(only('look')[1][1]).toBeCloseTo(0, 12)
    expect(only('look')[1][2]).toBeCloseTo(0.2, 12)
  })

  it('does not turn while the press stays inside the slop, and then catches up on the whole distance', () => {
    attach({ lookSpeed: 0.01, dragSlop: 4 })
    down({ x: 100, y: 100 })
    moveTo({ x: 102, y: 101, buttons: 1 })
    moveTo({ x: 99, y: 98, buttons: 1 })
    expect(only('look')).toHaveLength(0)
    moveTo({ x: 106, y: 100, buttons: 1 })
    // Nothing the finger travelled is lost: the first turn carries all 6 px.
    expect(only('look')[0][1]).toBeCloseTo(-0.06, 12)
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
