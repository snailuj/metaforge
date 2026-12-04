// Input: turns pointer, wheel and key events on one element into intents, and
// nothing else. It never calls pick or the camera. The component wires each
// intent: `look` and `move` go to camera.ts, `select`, `activate`, `copy`,
// `hover` and `context` go through pick(frame, x, y) to today's events.
//
// Coordinates in intents are CSS pixels from the element's top left, the same
// space as Frame. Angles are radians (camera.look), distances are world units
// (camera.move).
//
// The element must have `tabindex` (keys act only while it has focus) and
// `touch-action: none` (or the browser takes touch drags for scrolling). A press
// on the element focuses it. Reduced motion needs nothing here: every intent
// is the player's own continuous input, and the guided move a double click
// starts is the camera's to cut short. So there is no reducedMotion option.
//
// CONTROLS (approved)
//   mouse   drag looks; W A S D or arrows move; wheel moves forward and back;
//           double click flies; right click copies
//   touch   one-finger drag looks; pinch moves forward and back; two-finger
//           drag slides sideways; tap selects; double tap flies; long press copies
//
// STATE MACHINE
// Four small machines run side by side. They share no state, except that a
// finger that is part of a pinch can never become a tap.
//
// 1. Pointer machine (one gesture at a time)
//   states
//     IDLE      no pointer tracked.
//     PRESSED   one pointer down, still inside the slop. Touch and pen run the
//               long-press timer. Presentation: none yet (the press has no
//               effect until it resolves).
//     LOOKING   one pointer down and past the slop. Every move emits look.
//     PINCHING  two touch pointers down. Every move emits move: change in finger
//               spread gives forward, change in midpoint gives right and up.
//     SPENT     the gesture was used up (a pinch ended, or a long press fired).
//               Pointers still down are ignored until the last one lifts.
//   slop: `dragSlop` CSS px for mouse and pen, `touchSlop` for touch.
//   events and transitions
//     pointerdown, mouse button 0 or touch or pen, new pointer id
//       IDLE                      -> PRESSED. Capture the pointer, focus the element.
//       PRESSED or LOOKING        -> PINCHING if both pointers are touch: stop
//                                    the long-press timer, drop any tap, take
//                                    fresh baselines so nothing jumps. A mouse or
//                                    pen second pointer, or a different pointer
//                                    type, is ignored and not tracked.
//       PINCHING or SPENT         -> unchanged. A third finger is ignored.
//     pointerdown with an id already tracked (an up was lost)
//                                 -> everything dropped as if IDLE, then as IDLE.
//     pointerdown, mouse button 1 or 2 -> ignored. Right click arrives as contextmenu.
//     pointermove, tracked pointer
//       PRESSED, inside slop      -> PRESSED, nothing.
//       PRESSED, past slop        -> LOOKING. Stop the long-press timer. Emit
//                                    look for the whole distance since the press.
//       LOOKING                   -> LOOKING, look(delta since last move).
//       PINCHING                  -> PINCHING, move(spread, midpoint deltas).
//       SPENT                     -> SPENT, nothing.
//     pointermove, untracked pointer
//       mouse or pen, no button   -> hover(x, y). Touch never hovers, so a tap
//                                    cannot leave a path lit after the finger lifts.
//                                    Hover is not emitted while a press is tracked.
//     pointerup, tracked pointer
//       PRESSED                   -> IDLE. A tap: see machine 2.
//       LOOKING                   -> IDLE. No intent: a drag never selects.
//       PINCHING                  -> SPENT (the other finger is still down).
//       SPENT                     -> SPENT while a pointer remains, else IDLE.
//       then, for mouse and pen   -> hover(x, y) if the point is inside the
//                                    element, else hoverEnd. Release the capture.
//     pointercancel, lostpointercapture (tracked pointer, still down)
//       PRESSED, LOOKING          -> IDLE. Nothing is emitted: no tap, no copy.
//       PINCHING                  -> SPENT.   SPENT -> as pointerup.
//     pointerup or pointercancel on the window, tracked pointer
//                                 -> as the same event on the element. This ends a
//                                    drag released outside when capture was refused.
//                                    After pointerup the pointer is untracked, so
//                                    the same event arriving twice is harmless.
//     window blur                 -> IDLE, every pointer dropped, nothing emitted.
//                                    The up that would end the gesture never comes.
//     pointerleave on the element
//       IDLE                      -> hoverEnd (if hover was emitted). Mouse and pen only.
//       any pressed state         -> ignored. Capture keeps the gesture; the
//                                    release decides hover (see pointerup).
//     long-press timer, `longPressMs`, touch and pen only
//       PRESSED                   -> SPENT and copy(x, y), if isTarget(x, y) is not
//                                    false. If it is false, stays PRESSED and the
//                                    lift is an ordinary tap.
//       any other state           -> cannot fire (the timer is stopped on leaving PRESSED).
//
// 2. Tap machine (a click or tap versus a double click or double tap)
//   states
//     TAP_IDLE  no tap waiting.
//     TAP_WAIT  one tap released, `doubleTapMs` timer running, its point kept.
//   events and transitions, on each tap from machine 1
//     TAP_IDLE, isTarget(x, y) is false
//                  -> TAP_IDLE, select(x, y) now. Empty space has nothing to
//                     double click, so it does not wait.
//     TAP_IDLE     -> TAP_WAIT. Nothing is emitted yet.
//     TAP_WAIT, second tap within `doubleTapSlop` of the first
//                  -> TAP_IDLE, timer stopped, activate(x, y) of the second tap.
//                     No select is ever emitted for a double. A third tap starts again.
//     TAP_WAIT, second tap farther away
//                  -> select(first) now, then the second tap is handled as from TAP_IDLE.
//     TAP_WAIT, timer fires -> TAP_IDLE, select(x, y) of the first tap.
//     detach       -> TAP_IDLE, nothing emitted.
//   The point is not resolved to a word here. The component picks at the moment the
//   intent arrives, so if the camera moved during the wait it picks against the
//   later frame. That is the same delay today's click has.
//
// 3. Keys machine
//   states    KEYS_UP, KEYS_HELD (a set of the direction keys down)
//   keydown of W A S D or an arrow, with the element focused
//                  -> KEYS_HELD. preventDefault (no page scroll). Repeats change nothing.
//                     Ignored when the target is an input, textarea, select or
//                     editable text, and when ctrl, meta or alt is down. `keysHeld(true)`
//                     on the first key so the component keeps its frame loop awake.
//   keyup          -> key removed; KEYS_UP when the set is empty, with keysHeld(false).
//   element blur, window blur, detach -> KEYS_UP. A key released while the focus
//                     was elsewhere would otherwise stay down for ever.
//   tick(dtMs)     -> in KEYS_HELD emits move(forward, right, 0) of speed times dt.
//                     Opposite keys cancel; a diagonal is not faster. A key pressed
//                     and released between two ticks still moves for one tick.
//   Keys use `event.code`, so they sit on the same physical keys on every layout.
//
// 4. Wheel (stateless)
//   wheel          -> move(forward, 0, 0), preventDefault always, in any pointer
//                     state (so a wheel during a drag adds to it). Scrolling up
//                     moves forward. deltaX is ignored.
//
// Right click and the browser's own long-press menu
//   contextmenu from a mouse        -> context(x, y); preventDefault if it returns true.
//   contextmenu from touch or pen, or within 1,000 ms of one ending
//                                   -> preventDefault, nothing emitted. Android raises
//                                      it from the same long press that already copied.
//
// Repeated gestures
//   tap, tap: a double (above). double, double: each flies again, the camera restarts
//   its move. long press, long press and right click, right click: each copies again;
//   the clipboard is overwritten with the same word. A wheel or key repeat moves again.
//
// Undo: every intent moves the camera or selects; the "Return to word" button is
// the inverse of any camera move and selecting elsewhere is the inverse of select.
// `copy` replaces the clipboard and has no inverse; it is harmless.
//
// Cost: one pointer or wheel event is O(1) and allocates only the intent's
// arguments. Nothing runs between events except the two timers.

export interface InputHandlers {
  /** Turn the camera: `camera.look(cam, dYaw, dPitch)`. */
  look(dYaw: number, dPitch: number): void
  /** Shift the camera along its own axes: `camera.move(cam, forward, right, up)`. */
  move(forward: number, right: number, up: number): void
  /** The mouse or pen is over the element at this point. Never fired for touch. */
  hover?(x: number, y: number): void
  /** The mouse or pen left the element, or began a drag. */
  hoverEnd?(): void
  /** A click or tap that was not the first half of a double. */
  select(x: number, y: number): void
  /** A double click or double tap. */
  activate(x: number, y: number): void
  /** A touch long press. */
  copy(x: number, y: number): void
  /** A right click. Return true to suppress the browser's menu. */
  context?(x: number, y: number): boolean
  /** Whether a word is under the point. Absent means yes. A tap on nothing is not held back for a possible double. */
  isTarget?(x: number, y: number): boolean
  /** The first direction key went down (true) or the last came up (false): keep calling `tick` while true. */
  keysHeld?(held: boolean): void
}

export interface InputOptions {
  /** Radians of turn per CSS pixel dragged. */
  lookSpeed?: number
  /** Movement in world units per second while a direction key is held. */
  moveSpeed?: number
  /** World units per CSS pixel of wheel delta. */
  wheelSpeed?: number
  /** World units per CSS pixel the two fingers spread. */
  pinchSpeed?: number
  /** World units per CSS pixel the midpoint of two fingers travels. */
  slideSpeed?: number
  /** CSS pixels a mouse or pen may move before a press becomes a drag. */
  dragSlop?: number
  /** CSS pixels a finger may move before a press becomes a drag. */
  touchSlop?: number
  /** How long a first click waits for a second, ms. Today's value. */
  doubleTapMs?: number
  /** How far the second tap may be from the first, CSS pixels. */
  doubleTapSlop?: number
  /** How long a touch press holds still before it copies, ms. */
  longPressMs?: number
}

// Defaults are first guesses: how the controls feel is for the player to judge.
const DEFAULTS: Required<InputOptions> = {
  lookSpeed: 0.004,
  moveSpeed: 80,
  wheelSpeed: 0.15,
  pinchSpeed: 0.5,
  slideSpeed: 0.3,
  dragSlop: 4,
  touchSlop: 10,
  doubleTapMs: 300,
  doubleTapSlop: 24,
  longPressMs: 500,
}

interface Tracked {
  id: number
  type: string
  /** Client coordinates. */
  x: number
  y: number
  startX: number
  startY: number
}

type PointerState = 'idle' | 'pressed' | 'looking' | 'pinching' | 'spent'

/** Wire the element's events to the handlers. Returns the detach function. */
export function attachInput(el: HTMLElement, handlers: InputHandlers, options: InputOptions = {}): () => void {
  const o = { ...DEFAULTS, ...options }
  const win = el.ownerDocument.defaultView
  const pointers = new Map<number, Tracked>()
  let state: PointerState = 'idle'

  const local = (clientX: number, clientY: number): [number, number] => {
    const r = el.getBoundingClientRect()
    return [clientX - r.left, clientY - r.top]
  }

  const release = (p: Tracked) => {
    try { el.releasePointerCapture?.(p.id) } catch { /* capture already gone */ }
  }

  const dropAll = () => {
    for (const p of pointers.values()) release(p)
    pointers.clear()
    state = 'idle'
  }

  const slopFor = (type: string) => (type === 'touch' ? o.touchSlop : o.dragSlop)

  const onDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (pointers.has(e.pointerId)) dropAll()
    if (state === 'idle') {
      if (el.tabIndex >= 0 && el.ownerDocument.activeElement !== el) el.focus({ preventScroll: true })
      pointers.set(e.pointerId, { id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY })
      try { el.setPointerCapture?.(e.pointerId) } catch { /* the pointer is gone already; the window listeners still end the gesture */ }
      state = 'pressed'
    }
  }

  const onMove = (e: PointerEvent) => {
    const p = pointers.get(e.pointerId)
    if (!p) return
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    if (state === 'pressed') {
      const slop = slopFor(p.type)
      if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) <= slop) return
      state = 'looking'
      // The whole distance since the press, so the slop costs the player nothing.
      handlers.look(-(e.clientX - p.startX) * o.lookSpeed, (e.clientY - p.startY) * o.lookSpeed)
    } else if (state === 'looking') {
      handlers.look(-dx * o.lookSpeed, dy * o.lookSpeed)
    }
    p.x = e.clientX
    p.y = e.clientY
  }

  const onUp = (e: PointerEvent) => {
    const p = pointers.get(e.pointerId)
    if (!p) return
    release(p)
    pointers.delete(e.pointerId)
    if (pointers.size === 0) state = 'idle'
  }

  el.addEventListener('pointerdown', onDown)
  el.addEventListener('pointermove', onMove)
  el.addEventListener('pointerup', onUp)

  return () => {
    el.removeEventListener('pointerdown', onDown)
    el.removeEventListener('pointermove', onMove)
    el.removeEventListener('pointerup', onUp)
    dropAll()
    void win
    void local
  }
}
