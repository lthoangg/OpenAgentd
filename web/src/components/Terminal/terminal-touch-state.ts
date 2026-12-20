import { defineMachine } from '@/utils/machine'
import { LONG_PRESS_MOVE_TOLERANCE } from '@/hooks/use-long-press'
import { steerAxis, type SteerAxis } from './terminal-touch-steer'

/**
 * The touch gesture on the terminal surface (``use-terminal-touch.ts``).
 * xterm.js 6 has no touch handling of its own (xtermjs/xterm.js#5489), so
 * every finger on the terminal goes through this one machine. There are four
 * gestures: tap (xterm focuses, the keyboard comes up), drag (scroll), hold
 * and lift (select the word), and hold then drag (steer the cursor).
 *
 * - ``pressed``: a finger is down and has not decided yet.
 * - ``scrolling``: it moved before the hold time; the output scrolls with it.
 * - ``held``: it stayed still for the hold time: the word under it is
 *   selected. Moved, it becomes ``steering``.
 * - ``steering``: a held finger drags; its travel from ``x0``, ``y0`` along
 *   ``axis`` (the first move's) is sent as arrow keys
 *   (``terminal-touch-steer.ts``), and the word it selected is dropped.
 *
 * The hold timer, the arrow keys and the scroll's momentum are effects the
 * hook runs around these moves. A second finger ends the gesture: two
 * fingers do nothing.
 */
export type TouchGesture =
  | { kind: 'idle' }
  | { kind: 'pressed'; x0: number; y0: number; t0: number }
  /** ``y``/``t``: the last sample; ``velocity``: px per ms, downward positive. */
  | { kind: 'scrolling'; y: number; t: number; velocity: number }
  | { kind: 'held'; x0: number; y0: number }
  | { kind: 'steering'; x0: number; y0: number; axis: SteerAxis }

export type TouchGestureEvent =
  | { type: 'down'; x: number; y: number; t: number }
  | { type: 'move'; x: number; y: number; t: number }
  | { type: 'hold' }
  | { type: 'up' }
  | { type: 'cancel' }

export const TOUCH_IDLE: TouchGesture = { kind: 'idle' }

const beyond = (dx: number, dy: number) => Math.abs(dx) > LONG_PRESS_MOVE_TOLERANCE || Math.abs(dy) > LONG_PRESS_MOVE_TOLERANCE
const idle = () => TOUCH_IDLE

export const terminalTouchMachine = defineMachine<TouchGesture, TouchGestureEvent>('terminal touch', {
  idle: {
    down: (_, e) => ({ kind: 'pressed', x0: e.x, y0: e.y, t0: e.t }),
    // A hold timer that fired as the finger lifted: nothing is pressed now.
    hold: (s) => s,
    // The lift or cancel of a gesture a second finger already ended.
    up: (s) => s,
    cancel: (s) => s,
  },
  pressed: {
    move: (s, e) => (beyond(e.x - s.x0, e.y - s.y0) ? { kind: 'scrolling', y: e.y, t: e.t, velocity: 0 } : s),
    hold: (s) => ({ kind: 'held', x0: s.x0, y0: s.y0 }),
    up: idle,
    cancel: idle,
  },
  scrolling: {
    move: (s, e) => {
      const dt = Math.max(1, e.t - s.t)
      // Smoothed, so one jittery sample does not decide the fling.
      const velocity = 0.8 * ((e.y - s.y) / dt) + 0.2 * s.velocity
      return { kind: 'scrolling', y: e.y, t: e.t, velocity }
    },
    up: idle,
    cancel: idle,
  },
  held: {
    move: (s, e) => (beyond(e.x - s.x0, e.y - s.y0) ? { kind: 'steering', x0: s.x0, y0: s.y0, axis: steerAxis(e.x - s.x0, e.y - s.y0) } : s),
    up: idle,
    cancel: idle,
  },
  steering: {
    move: (s) => s,
    up: idle,
    cancel: idle,
  },
})
