// Input: turns pointer, wheel and key events on one element into intents, and
// nothing else. It never calls pick or the camera. The component wires each
// intent: `look`, `orbit` and `move` go to camera.ts (the component picks the
// word `orbit` turns round), `select`, `activate`, `copy`, `hover` and `context`
// go through pick(frame, x, y) to today's events.
//
// Coordinates in intents are CSS pixels from the element's top left, the same
// space as Frame. Angles are radians (camera.look, camera.orbit), distances are
// world units (camera.move).
//
// The element must have `tabindex` (keys act only while it has focus) and
// `touch-action: none` (or the browser takes touch drags for scrolling). A press
// on the element focuses it. Reduced motion needs nothing here: every intent
// is the player's own continuous input (a drag follows the pointer; the
// component, not this module, eases a turn after the pointer and lets it coast
// to rest, and skips that under reduced motion), and the guided move a double
// click starts is the camera's to cut short. So there is no reducedMotion option.
//
// CONTROLS
// Approved: the rows of the table in docs/plans/2026-11-19-canvas-graph-switch.md,
// "Free flight, effects and grade mode", copied as written. Its drag cells changed on
// 12 December (the first item below).
//
//   | Input | Turn the graph | Look around | Move | Other |
//   | Mouse and keys | Drag, round the word last flown to | Shift and drag | W A S D or arrow keys, wheel for forward and back | Double click a word to fly to it |
//   | Touch | One-finger drag, round the word last flown to | None | Pinch for forward and back, two-finger drag to slide sideways | Tap a word to select, double tap to fly to it |
//
// Added to that table, and where each came from:
//   - The Turn the graph column, and Shift with a drag to look around: a drag turned the camera
//     in place until 12 December. Source: the user's request that day ("with the old graph,
//     this rotated the graph around the centered word") and the coordinator's rulings.
//   - Right click copies a word. Source: the plan's build-step row Pick-Matches-The-Picture
//     ("click, double click, right-click, long-press to copy"), which keeps today's right click.
//   - Long press copies a word (touch and pen). Source: the plan's review table, row Touch copy.
//   - The two-finger slide moves on both screen axes (right and up), not only sideways.
//     Source: the designer's ruling, pending the user's call.
//   - Shift with an arrow key looks (Left and Right turn, Up and Down tilt) at `keyLookSpeed`.
//     Source: the designer's ruling, pending the user's call. It is its own commit, to revert.
//   - A trackpad pinch (a wheel with ctrl) moves forward and back, five times as far as a
//     plain wheel, and a sideways wheel delta slides sideways. Source: the coordinator's ruling.
//   - After a pinch, the finger left drags again, from a fresh slop. Source: the designer's ruling.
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
//     DRAGGING  one pointer down and past the slop. Every move emits the drag: orbit,
//               or look for a mouse or pen move with Shift held (machine 1a).
//     PINCHING  two touch pointers down. Every move emits move: change in finger
//               spread gives forward, change in midpoint gives right and up. Each of
//               the three axes has its own baseline and sends nothing until it has
//               changed by `deadZone` (2 px), so a pinch does not drift sideways and
//               a slide does not creep forward; slow movement still adds up.
//     REJOINED  the one finger left after a pinch. It drags again once it has moved
//               `touchSlop` from where the pinch ended (the drag covers that whole
//               distance), but is never a tap or a long press. A new touch makes
//               another pinch.
//     SPENT     a long press fired. The finger is ignored until it lifts.
//   slop: `dragSlop` CSS px for mouse and pen, `touchSlop` for touch.
//   events and transitions
//     pointerdown, mouse button 0 or touch or pen, new pointer id
//       IDLE                      -> PRESSED. Capture the pointer, focus the element.
//       PRESSED, DRAGGING or REJOINED -> PINCHING if both pointers are touch: stop
//                                    the long-press timer, drop any tap, take
//                                    fresh baselines so nothing jumps. A mouse or
//                                    pen second pointer, or a different pointer
//                                    type, is ignored and not tracked.
//       PINCHING or SPENT         -> unchanged. A third finger is ignored.
//     pointerdown with an id already tracked, or any primary pointer while one of
//     its type is tracked (an up was lost; Chromium gives each touch a new id)
//                                 -> everything dropped as if IDLE, then as IDLE.
//                                    A finger that is not primary joins the one before it.
//     pointerdown, mouse button 1 or 2 -> ignored. Right click arrives as contextmenu.
//     pointermove, tracked pointer
//       PRESSED, inside slop      -> PRESSED, nothing.
//       PRESSED, past slop        -> DRAGGING. Stop the long-press timer. hoverEnd, so
//                                    the word under the pointer is not left lit as it
//                                    moves away. Emit the drag for the whole distance
//                                    since the press.
//       DRAGGING                  -> DRAGGING, the drag for the delta since the last move.
//       PINCHING                  -> PINCHING, move(spread, midpoint deltas).
//       REJOINED, inside slop     -> REJOINED, nothing. Past `touchSlop` from where the
//                                    pinch ended: DRAGGING, with the drag for that whole distance.
//       SPENT                     -> SPENT, nothing.
//     pointermove, tracked mouse or pen with no button down (its up was lost)
//                                 -> as pointercancel (no tap), then as an untracked move.
//     pointermove, untracked pointer
//       mouse or pen, no button   -> hover(x, y). Touch never hovers, so a tap
//                                    cannot leave a path lit after the finger lifts.
//                                    Hover is not emitted while a press is tracked.
//     pointerup, tracked pointer
//       PRESSED                   -> IDLE. A tap: see machine 2, unless the point is
//                                    outside the element, which is no click on it.
//       DRAGGING                  -> IDLE. No intent: a drag never selects.
//       PINCHING                  -> REJOINED (the other finger is still down).
//       REJOINED                  -> IDLE; no tap.
//       SPENT                     -> IDLE; no tap.
//       then, for mouse and pen   -> hover(x, y) if the point is inside the
//                                    element, else hoverEnd if one was showing. Release
//                                    the capture.
//     pointercancel, lostpointercapture (tracked pointer, still down)
//       PRESSED, DRAGGING         -> IDLE. Nothing is emitted: no tap, no copy.
//       PINCHING                  -> REJOINED (the other finger is still down).
//       REJOINED, SPENT           -> IDLE; no tap.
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
// 1a. The drag (what each move that emits one sends; no state of its own)
//     touch, or mouse or pen with shiftKey false on this move
//                  -> orbit(dx * orbitSpeed, -dy * orbitSpeed). The graph turns round the
//                     pivot word and its near side follows the pointer; the pivot keeps its
//                     screen point. A drag the height of the view is one full turn.
//     mouse or pen with shiftKey true on this move
//                  -> look(-dx * lookSpeed, dy * lookSpeed). The camera turns in place.
//     Shift is read from each move, so pressing or releasing it mid-drag switches between
//     turning the graph and looking from that move on, as Shift does for held arrows. Each
//     move goes to one of the two, so no pixel is lost or counted twice. Touch ignores
//     shiftKey (a hardware keyboard can set it): touch has no look-around.
//
// 2. Tap machine (a click or tap versus a double click or double tap)
//   states
//     TAP_IDLE  no tap waiting.
//     TAP_WAIT  one tap released, `doubleTapMs` timer running, its point kept.
//               Presentation: tapWait(point) on entry and tapWait(null) on leaving,
//               before the select or activate, so the component draws the pressed
//               ring on the word at that point for the length of the wait.
//   events and transitions, on each tap from machine 1
//     TAP_IDLE, isTarget(x, y) is false
//                  -> TAP_IDLE, select(x, y) now. Empty space has nothing to
//                     double click, so it does not wait.
//     TAP_IDLE     -> TAP_WAIT. Nothing is emitted yet.
//     TAP_WAIT, second tap within `doubleTapSlop` (finger) or `doubleClickSlop`
//               (mouse, pen) of the first
//                  -> TAP_IDLE, timer stopped, activate(x, y) of the second tap.
//                     No select is ever emitted for a double. A third tap starts again.
//     TAP_WAIT, second tap farther away, or on empty space (isTarget false)
//                  -> select(first) now, then the second tap is handled as from TAP_IDLE.
//     TAP_WAIT, timer fires -> TAP_IDLE, select(x, y) of the first tap.
//     detach       -> TAP_IDLE, nothing emitted.
//   The point is not resolved to a word here. The component picks at the moment the
//   intent arrives, so if the camera moved during the wait it picks against the
//   later frame. That is the same delay today's click has.
//
// 3. Keys machine
//   states    KEYS_UP, KEYS_HELD (the direction keys down, by physical key)
//   keydown of W A S D or an arrow, with the element focused
//                  -> KEYS_HELD. preventDefault (no page scroll). A repeat changes
//                     nothing. Ignored, and not prevented, when the target is in an
//                     input, textarea, select or editable text, when ctrl, meta or
//                     alt is down, during IME composition (isComposing), and for any
//                     other key. keysHeld(true) on the first key, so the component
//                     keeps its frame loop awake. A tap left over from an earlier
//                     burst, never ticked, is dropped when a new burst starts.
//   keyup          -> that key leaves the set; KEYS_UP when it is empty, with
//                     keysHeld(false) at once, or, if a pressed key has not yet been
//                     used by a tick, from the tick that uses it.
//   keydown or keyup of MetaLeft or MetaRight
//                  -> KEYS_UP with keysHeld(false). macOS sends no keyup for a key
//                     pressed while Cmd is down.
//   focusout of the element (focus moving to something outside it), window blur
//                  -> KEYS_UP with keysHeld(false). A key released while the focus
//                     was elsewhere would otherwise stay down for ever.
//   detach         -> KEYS_UP, silently.
//   tick(dtMs), called once per frame by the component
//                  -> move(forward, right, 0), `moveSpeed` times dtMs (capped at
//                     100 ms). Opposite keys cancel; two keys for one direction
//                     count once; a diagonal is as fast as a straight line. A key
//                     pressed and released between two ticks still moves for the
//                     next one. A negative or NaN dt moves nothing. Returns true while a
//                     key is down: the next frame is needed.
//   Shift with ArrowLeft, ArrowRight, ArrowUp or ArrowDown
//                  -> tick emits look(yaw, pitch) of `keyLookSpeed` (1.2 rad/s) times dt
//                     instead of moving: Left and Right turn, Up and Down tilt. Shift
//                     is read at each tick (from the last key event), so pressing or
//                     releasing it mid-hold switches the held arrows between looking
//                     and moving. W A S D move whatever Shift does. Shift alone is not
//                     a held key. Blur, focusout and Cmd clear it with the other keys.
//   Keys use `event.code`, so they sit on the same physical keys on every layout.
//   "Up" and "down" in space are not bound: no approved key exists for them.
//
// 4. Wheel (stateless)
//   wheel          -> move(forward, right, 0), preventDefault always, in any pointer
//                     state (so a wheel during a drag adds to it). Scrolling up
//                     moves forward; a positive deltaX slides right, at the same
//                     `wheelSpeed`. A wheel with ctrl (a trackpad pinch) moves five
//                     times as far on deltaY. A line delta counts 16 px and a page
//                     delta the element's height.
//
// Options: defaults are first guesses. `lookSpeed`, `slideSpeed`, `orbitSpeed`, `wheelSpeed`
// and `pinchSpeed` should follow the camera (`speedsFor(height, fov, depth)`: 1 / focal,
// depth / focal, 2 pi / height, depth / 400 and 2 depth / height); the component passes them to `setOptions` on the handle at start
// and on every resize.
//
// Right click and the browser's own long-press menu
//   contextmenu from a mouse        -> context(x, y); preventDefault if it returns true.
//   contextmenu from touch or pen, or within 1,000 ms of one ending
//                                   -> preventDefault, nothing emitted. Android raises
//                                      it from the same long press that already copied.
//
// Repeated gestures
//   drag, drag: each turns the graph again from where the camera is. A drag and the same
//   drag back return the camera to where it was, unless the tilt limit cut one short or
//   the pivot word moved in between. tap, tap: a double (above). double, double: each
//   flies again, the camera restarts its move. long press, long press and right click, right click: each copies again;
//   the clipboard is overwritten with the same word. A wheel or key repeat moves again.
//
// Undo: every intent moves the camera or selects; the "Return to word" button is
// the inverse of any camera move (and makes the central word the pivot again), and
// selecting elsewhere is the inverse of select.
// `copy` replaces the clipboard and has no inverse; it is harmless.
//
// Cost: a pointer, wheel or key event is O(1). A pointer event or a tap reads the
// element's bounding rect (a layout read, cheap once layout is clean); a move or
// contextmenu event allocates a small array or object; `tick` allocates a Set and
// an array each frame while a key is held. A pinch move allocates one object. At
// most two timers run (long press, tap wait). Nothing runs between events.

export interface InputHandlers {
  /** Turn the camera in place: `camera.look(cam, dYaw, dPitch)`. */
  look(dYaw: number, dPitch: number): void
  /** Turn the graph round its pivot word: `camera.orbit(cam, pivot, dYaw, dPitch)`. */
  orbit(dYaw: number, dPitch: number): void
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
  /** A direction key went down (true), or none is held and no tap is waiting for a tick (false): keep calling `tick` while true. */
  keysHeld?(held: boolean): void
  /** A tap began waiting out the double-click window at this point (draw the pressed ring there), or the wait ended (null), just before its select or activate. */
  tapWait?(at: { x: number; y: number } | null): void
}

export interface InputOptions {
  /** Radians the camera turns in place per CSS pixel dragged with Shift. */
  lookSpeed?: number
  /** Radians the graph turns round its pivot per CSS pixel dragged. */
  orbitSpeed?: number
  /** Movement in world units per second while a direction key is held. */
  moveSpeed?: number
  /** World units per CSS pixel of wheel delta. */
  wheelSpeed?: number
  /** World units per CSS pixel the two fingers spread. */
  pinchSpeed?: number
  /** Radians a second that Shift and an arrow key turn or tilt the camera. */
  keyLookSpeed?: number
  /** CSS pixels a pinch or slide must change by, on each axis, before it moves anything. */
  deadZone?: number
  /** World units per CSS pixel the midpoint of two fingers travels. */
  slideSpeed?: number
  /** CSS pixels a mouse or pen may move before a press becomes a drag. */
  dragSlop?: number
  /** CSS pixels a finger may move before a press becomes a drag. */
  touchSlop?: number
  /** How long a first click waits for a second, ms. Today's value. */
  doubleTapMs?: number
  /** How far a second finger tap may be from the first, CSS pixels. */
  doubleTapSlop?: number
  /** The same for a mouse or pen click: a pointer is steadier than a finger. */
  doubleClickSlop?: number
  /** How long a touch press holds still before it copies, ms. */
  longPressMs?: number
}

/** Used when the camera gives nothing usable; see `speedsFor`. */
const LOOK_FALLBACK = 0.0018
const SLIDE_FALLBACK = 0.2
const ORBIT_FALLBACK = (2 * Math.PI) / 600
const WHEEL_FALLBACK = 0.1
const PINCH_FALLBACK = 0.4
/** Share of the depth one wheel notch (100 px of delta) moves the camera. */
const WHEEL_NOTCH_SHARE = 0.25
/** Share of the depth a pinch spread of a quarter of the view's height moves the camera. */
const PINCH_QUARTER_SHARE = 0.5

/**
 * The look and slide speeds that make a drag follow the picture one to one:
 * `lookSpeed` is one pixel's angle at the centre of the view (1 / focal), and
 * `slideSpeed` is the world distance one pixel spans at `depth` (depth / focal),
 * where focal = (height / 2) / tan(fov / 2) in pixels. Pass the camera's height
 * in CSS pixels, its vertical field of view in degrees and the depth of what the
 * player is working with (the graph's centre, or the word under the fingers).
 * Zoom follows the depth too: a wheel notch closes a quarter of it and a pinch
 * spread of a quarter of the view's height closes half, so a far graph comes
 * near in a few notches instead of dozens.
 * Anything unusable gives the fixed fallbacks. Hand the result to `setOptions`
 * whenever the viewport resizes.
 */
export function speedsFor(heightPx: number, fovDeg: number, depth: number): { lookSpeed: number; slideSpeed: number; orbitSpeed: number; wheelSpeed: number; pinchSpeed: number } {
  const fallback = { lookSpeed: LOOK_FALLBACK, slideSpeed: SLIDE_FALLBACK, orbitSpeed: ORBIT_FALLBACK, wheelSpeed: WHEEL_FALLBACK, pinchSpeed: PINCH_FALLBACK }
  if (!(fovDeg > 0 && fovDeg < 180)) return fallback
  const focal = heightPx / 2 / Math.tan((fovDeg * Math.PI) / 360)
  const lookSpeed = 1 / focal
  const slideSpeed = depth / focal
  if (!(focal > 0 && Number.isFinite(lookSpeed) && depth > 0 && Number.isFinite(slideSpeed))) return fallback
  // The old graph's orbit controls: a drag the height of the view turns the graph once round.
  return {
    lookSpeed,
    slideSpeed,
    orbitSpeed: (2 * Math.PI) / heightPx,
    wheelSpeed: (depth * WHEEL_NOTCH_SHARE) / 100,
    pinchSpeed: (depth * PINCH_QUARTER_SHARE) / (heightPx / 4),
  }
}

// Defaults are first guesses: how the controls feel is for the player to judge.
const DEFAULTS: Required<InputOptions> = {
  lookSpeed: LOOK_FALLBACK,
  orbitSpeed: ORBIT_FALLBACK,
  moveSpeed: 60,
  wheelSpeed: WHEEL_FALLBACK,
  pinchSpeed: PINCH_FALLBACK,
  slideSpeed: SLIDE_FALLBACK,
  dragSlop: 4,
  touchSlop: 10,
  keyLookSpeed: 1.2,
  deadZone: 2,
  doubleTapMs: 300,
  doubleTapSlop: 32,
  doubleClickSlop: 8,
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

// `rejoined`: the one finger left after a pinch. It may drag again, but is never a tap or a long press.
type PointerState = 'idle' | 'pressed' | 'dragging' | 'pinching' | 'rejoined' | 'spent'

/** The detach function, which also carries `tick`. */
export type InputHandle = (() => void) & {
  /** Change speeds or slops from now on, for instance after a resize (see `speedsFor`). Unnamed or undefined options keep their value. */
  setOptions(partial: InputOptions): void
  /**
   * Apply the held direction keys for `dtMs` of a frame. Call it once per frame
   * while `keysHeld(true)` is the latest report. Returns whether a key is still
   * down, which is whether the next frame is needed.
   */
  tick(dtMs: number): boolean
}

/** A stalled tab's first tick back is capped, so the camera does not leap. */
const MAX_TICK_MS = 100
/** How much more a ctrl wheel (a trackpad pinch) moves than a plain one. */
const TRACKPAD_PINCH_SCALE = 5
/** Pixels a wheel line is worth, for browsers that report lines. */
const WHEEL_LINE_PX = 16

/** Each direction key and the axis it drives: [forward, right]. Keyed by physical key, not letter. */
const KEY_AXES: Readonly<Record<string, readonly [number, number]>> = {
  KeyW: [1, 0], ArrowUp: [1, 0],
  KeyS: [-1, 0], ArrowDown: [-1, 0],
  KeyA: [0, -1], ArrowLeft: [0, -1],
  KeyD: [0, 1], ArrowRight: [0, 1],
}

/** The arrow keys and the turn each makes, with Shift held: [yaw, pitch]. */
const ARROW_LOOK: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
}

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** After a touch ends, how long a contextmenu event is still taken as its long press, ms. */
const TOUCH_MENU_WINDOW_MS = 1000

/** Wire the element's events to the handlers. Returns the detach function. */
export function attachInput(el: HTMLElement, handlers: InputHandlers, options: InputOptions = {}): InputHandle {
  const o: Required<InputOptions> = { ...DEFAULTS }
  const setOptions = (partial: InputOptions) => {
    for (const [k, v] of Object.entries(partial)) if (v !== undefined) (o as unknown as Record<string, number>)[k] = v
  }
  setOptions(options)
  const pointers = new Map<number, Tracked>()
  let state: PointerState = 'idle'
  let longPress: ReturnType<typeof setTimeout> | null = null
  let waiting: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null
  let hovering = false
  let lastTouchAt = -Infinity

  const local = (clientX: number, clientY: number): [number, number] => {
    const r = el.getBoundingClientRect()
    return [clientX - r.left, clientY - r.top]
  }
  const within = (x: number, y: number) => {
    const r = el.getBoundingClientRect()
    return x >= 0 && y >= 0 && x <= r.width && y <= r.height
  }

  const release = (p: Tracked) => {
    try { el.releasePointerCapture?.(p.id) } catch { /* capture already gone */ }
  }
  const stopLongPress = () => {
    if (longPress !== null) clearTimeout(longPress)
    longPress = null
  }
  const dropAll = () => {
    stopLongPress()
    for (const p of pointers.values()) release(p)
    pointers.clear()
    state = 'idle'
  }
  const slopFor = (type: string) => (type === 'touch' ? o.touchSlop : o.dragSlop)
  const hoverCapable = (type: string) => type !== 'touch'

  const endHover = () => {
    if (!hovering) return
    hovering = false
    handlers.hoverEnd?.()
  }
  /** `checked`: the point may be off the element (a release after a captured drag). */
  const hoverAt = (clientX: number, clientY: number, checked: boolean) => {
    const [x, y] = local(clientX, clientY)
    if (!checked || within(x, y)) {
      hovering = true
      handlers.hover?.(x, y)
    } else endHover()
  }

  // The tap machine: a tap waits `doubleTapMs` for a second before it selects.
  const onTap = (x: number, y: number, type: string) => {
    if (waiting) {
      const first = waiting
      clearTimeout(first.timer)
      waiting = null
      handlers.tapWait?.(null)
      // A second tap on empty space is no double: it flushes the first select and selects the background.
      if (Math.hypot(x - first.x, y - first.y) <= (type === 'touch' ? o.doubleTapSlop : o.doubleClickSlop) && (!handlers.isTarget || handlers.isTarget(x, y))) {
        handlers.activate(x, y)
        return
      }
      handlers.select(first.x, first.y)
    }
    if (handlers.isTarget && !handlers.isTarget(x, y)) {
      handlers.select(x, y)
      return
    }
    const timer = setTimeout(() => {
      waiting = null
      handlers.tapWait?.(null)
      handlers.select(x, y)
    }, o.doubleTapMs)
    waiting = { x, y, timer }
    handlers.tapWait?.({ x, y })
  }

  /** Spread and midpoint of the two fingers, in client pixels. */
  let pinch = { d: 0, cx: 0, cy: 0 }
  const measure = () => {
    const [a, b] = pointers.values()
    return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 }
  }

  const track = (e: PointerEvent): Tracked => {
    const p: Tracked = { id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY }
    pointers.set(p.id, p)
    try { el.setPointerCapture?.(p.id) } catch { /* the pointer is gone already */ }
    return p
  }

  const onDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    // A new primary pointer means the gesture before it is over, whatever id it had: Chromium
    // gives every touch a new id, so a lost up is never met again by id.
    if (pointers.has(e.pointerId) || (e.isPrimary && [...pointers.values()].some(p => p.type === e.pointerType))) dropAll()
    if ((state === 'pressed' || state === 'dragging' || state === 'rejoined') && e.pointerType === 'touch' && [...pointers.values()][0].type === 'touch') {
      track(e)
      stopLongPress()
      state = 'pinching'
      // Fresh baselines: the fingers' distance apart is not a movement.
      pinch = measure()
      return
    }
    if (state !== 'idle') return
    if (el.tabIndex >= 0 && el.ownerDocument.activeElement !== el) el.focus({ preventScroll: true })
    const p = track(e)
    state = 'pressed'
    if (p.type !== 'mouse' && o.longPressMs > 0) {
      longPress = setTimeout(() => {
        longPress = null
        const [x, y] = local(p.x, p.y)
        if (state !== 'pressed' || (handlers.isTarget && !handlers.isTarget(x, y))) return
        state = 'spent'
        handlers.copy(x, y)
      }, o.longPressMs)
    }
  }

  /** A drag turns the graph round its pivot, which follows the pointer. Shift on a mouse or pen
   *  move turns the camera in place instead; touch has no Shift to give. */
  const drag = (type: string, dx: number, dy: number, shift: boolean) => {
    if (shift && type !== 'touch') handlers.look(-dx * o.lookSpeed, dy * o.lookSpeed)
    else handlers.orbit(dx * o.orbitSpeed, -dy * o.orbitSpeed)
  }

  const onMove = (e: PointerEvent) => {
    let p = pointers.get(e.pointerId)
    // A mouse or pen moving with no button down has lost its up: end the press, with no tap.
    if (p && p.type !== 'touch' && e.buttons === 0) {
      stopLongPress()
      finish(p)
      p = undefined
    }
    if (!p) {
      if (hoverCapable(e.pointerType) && e.buttons === 0 && pointers.size === 0) hoverAt(e.clientX, e.clientY, false)
      return
    }
    const dx = e.clientX - p.x
    const dy = e.clientY - p.y
    p.x = e.clientX
    p.y = e.clientY
    if (state === 'pressed' || state === 'rejoined') {
      if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) <= slopFor(p.type)) return
      state = 'dragging'
      stopLongPress()
      // The word under the pointer is about to move away; do not leave it lit.
      endHover()
      // The whole distance since the press, so the slop costs the player nothing.
      drag(p.type, e.clientX - p.startX, e.clientY - p.startY, e.shiftKey)
    } else if (state === 'dragging') {
      drag(p.type, dx, dy, e.shiftKey)
    } else if (state === 'pinching') {
      const now = measure()
      // Each axis keeps its own baseline, which moves only when the axis does: a pinch does not
      // drift sideways and a slide does not creep forward, and slow movement still adds up.
      const dSpread = now.d - pinch.d
      const dX = now.cx - pinch.cx
      const dY = now.cy - pinch.cy
      const spread = Math.abs(dSpread) >= o.deadZone
      const sideways = Math.abs(dX) >= o.deadZone
      const vertical = Math.abs(dY) >= o.deadZone
      if (spread) pinch.d = now.d
      if (sideways) pinch.cx = now.cx
      if (vertical) pinch.cy = now.cy
      // The world follows the fingers, so the camera slides the other way.
      if (spread || sideways || vertical) handlers.move(spread ? dSpread * o.pinchSpeed : 0, sideways ? -dX * o.slideSpeed : 0, vertical ? dY * o.slideSpeed : 0)
    }
  }

  /** A pointer is over for good. What the gesture becomes depends on who is left down. */
  const finish = (p: Tracked) => {
    pointers.delete(p.id)
    release(p)
    if (pointers.size === 0) {
      state = 'idle'
    } else if (state === 'pinching') {
      // A fresh start for the finger left: it must move a whole slop from here before it looks.
      const [left] = pointers.values()
      left.startX = left.x
      left.startY = left.y
      state = 'rejoined'
    } else state = 'spent'
  }

  const onUp = (e: PointerEvent) => {
    const p = pointers.get(e.pointerId)
    if (!p) return
    const wasPressed = state === 'pressed'
    stopLongPress()
    finish(p)
    if (p.type !== 'mouse') lastTouchAt = Date.now()
    if (wasPressed) {
      const [x, y] = local(e.clientX, e.clientY)
      // Released off the element, the press was not a click on it.
      if (within(x, y)) onTap(x, y, p.type)
    }
    if (pointers.size === 0 && hoverCapable(p.type)) hoverAt(e.clientX, e.clientY, true)
  }

  /** Cancel, lost capture: the gesture ends and nothing it was building toward happens. */
  const onCancel = (e: PointerEvent) => {
    const p = pointers.get(e.pointerId)
    if (!p) return
    stopLongPress()
    finish(p)
    if (p.type !== 'mouse') lastTouchAt = Date.now()
  }

  const onLeave = (e: PointerEvent) => {
    if (!hoverCapable(e.pointerType) || pointers.size > 0) return
    endHover()
  }

  const onContextMenu = (e: MouseEvent) => {
    const fromTouch = (e as PointerEvent).pointerType === 'touch' || [...pointers.values()].some(p => p.type !== 'mouse') || Date.now() - lastTouchAt < TOUCH_MENU_WINDOW_MS
    if (fromTouch) {
      e.preventDefault()
      return
    }
    // A ctrl-click on macOS is a press and a menu: the menu wins, so the press must not tap.
    if (state === 'pressed' || state === 'dragging') dropAll()
    const [x, y] = local(e.clientX, e.clientY)
    if (handlers.context?.(x, y)) e.preventDefault()
  }

  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const px = e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? el.clientHeight || 600 : 1
    // A trackpad pinch arrives as a wheel with ctrl and small deltas, so it is scaled up.
    const dy = e.deltaY * px * (e.ctrlKey ? TRACKPAD_PINCH_SCALE : 1)
    const dx = e.deltaX * px
    if (dy !== 0 || dx !== 0) handlers.move(-dy * o.wheelSpeed, dx * o.wheelSpeed, 0)
  }

  // Keys. `held` holds the keys down now; `tapped` those pressed since the
  // last tick, so a key released within one frame still moves for that frame.
  // `announced` is the last keysHeld report: it stays true until a tick has used
  // any pending tap, so a component that ticks only while keys are held still
  // makes the tick that consumes it.
  const held = new Set<string>()
  const tapped = new Set<string>()
  let announced = false
  // Shift as the last key event saw it; the tick reads it, so pressing or releasing Shift mid-hold
  // switches the held arrows between moving and looking.
  let shift = false
  const announce = (now: boolean) => {
    if (announced === now) return
    announced = now
    handlers.keysHeld?.(now)
  }
  const clearKeys = () => {
    shift = false
    tapped.clear()
    held.clear()
    announce(false)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    shift = e.shiftKey
    // macOS sends no keyup for a key pressed while Cmd is down, so Cmd frees every key.
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') return clearKeys()
    if (!(e.code in KEY_AXES) || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
    if ((e.target as Element | null)?.closest?.(EDITABLE)) return
    e.preventDefault()
    if (held.has(e.code)) return
    // Taps left from an earlier burst are not this press's.
    if (held.size === 0) tapped.clear()
    held.add(e.code)
    tapped.add(e.code)
    announce(true)
  }
  const onKeyUp = (e: KeyboardEvent) => {
    shift = e.shiftKey
    if (e.code === 'MetaLeft' || e.code === 'MetaRight') return clearKeys()
    if (held.delete(e.code) && held.size === 0 && tapped.size === 0) announce(false)
  }
  const onFocusOut = (e: FocusEvent) => {
    if (!(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) clearKeys()
  }
  const tick = (dtMs: number): boolean => {
    const live = new Set([...held, ...tapped])
    tapped.clear()
    // One step per direction, however many keys name it.
    const axes = [0, 0, 0, 0]
    let yaw = 0
    let pitch = 0
    for (const code of live) {
      if (shift && code in ARROW_LOOK) {
        // Shift turns the arrows from moving to looking.
        const [y, p] = ARROW_LOOK[code]
        yaw += y
        pitch += p
        continue
      }
      const [f, r] = KEY_AXES[code]
      if (f > 0) axes[0] = 1
      if (f < 0) axes[1] = 1
      if (r > 0) axes[2] = 1
      if (r < 0) axes[3] = 1
    }
    const forward = axes[0] - axes[1]
    const right = axes[2] - axes[3]
    const dt = Math.min(dtMs, MAX_TICK_MS)
    // `dt > 0` is false for a clock step back (negative) and for NaN: they move nothing.
    if ((forward !== 0 || right !== 0) && dt > 0) {
      const step = (o.moveSpeed * dt) / 1000 / Math.hypot(forward, right)
      handlers.move(forward * step, right * step, 0)
    }
    if ((yaw !== 0 || pitch !== 0) && dt > 0) handlers.look((Math.sign(yaw) * o.keyLookSpeed * dt) / 1000, (Math.sign(pitch) * o.keyLookSpeed * dt) / 1000)
    if (held.size === 0) announce(false)
    return held.size > 0
  }

  el.addEventListener('pointerdown', onDown)
  el.addEventListener('pointermove', onMove)
  el.addEventListener('pointerup', onUp)
  el.addEventListener('pointercancel', onCancel)
  el.addEventListener('lostpointercapture', onCancel)
  el.addEventListener('pointerleave', onLeave)
  el.addEventListener('contextmenu', onContextMenu)
  el.addEventListener('wheel', onWheel, { passive: false })
  el.addEventListener('keydown', onKeyDown)
  el.addEventListener('keyup', onKeyUp)
  el.addEventListener('focusout', onFocusOut)
  // Where capture was refused, a release outside the element is heard only here.
  const win = el.ownerDocument.defaultView
  const onBlur = () => {
    dropAll()
    clearKeys()
  }
  win?.addEventListener('pointerup', onUp)
  win?.addEventListener('pointercancel', onCancel)
  win?.addEventListener('blur', onBlur)

  const detach = () => {
    el.removeEventListener('wheel', onWheel)
    el.removeEventListener('keydown', onKeyDown)
    el.removeEventListener('keyup', onKeyUp)
    el.removeEventListener('focusout', onFocusOut)
    held.clear()
    tapped.clear()
    el.removeEventListener('pointerdown', onDown)
    el.removeEventListener('pointermove', onMove)
    el.removeEventListener('pointerup', onUp)
    el.removeEventListener('pointercancel', onCancel)
    el.removeEventListener('lostpointercapture', onCancel)
    el.removeEventListener('pointerleave', onLeave)
    el.removeEventListener('contextmenu', onContextMenu)
    win?.removeEventListener('pointerup', onUp)
    win?.removeEventListener('pointercancel', onCancel)
    win?.removeEventListener('blur', onBlur)
    dropAll()
    if (waiting) clearTimeout(waiting.timer)
    waiting = null
  }
  return Object.assign(detach, { tick, setOptions })
}
