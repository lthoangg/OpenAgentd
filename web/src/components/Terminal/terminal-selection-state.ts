import { defineMachine } from '@/utils/machine'
import { extendRange, type Cell, type CellRange } from './terminal-touch-select'

/**
 * Selecting terminal output with a finger (``use-terminal-touch-selection.ts``).
 * xterm.js selects only with a mouse, so on touch:
 *
 * - ``none``: nothing selected by touch.
 * - ``caret``: a hold on a blank cell or a separator: nothing to select, the
 *   floating bar offers Paste and Select all ``at`` the finger.
 * - ``selected``: ``range`` is selected. ``anchor`` is the part a drag keeps
 *   (the held word, or the far end while a handle moves); ``moving`` while
 *   a finger or a handle still drags, when the floating bar hides.
 *
 * The range is drawn by xterm (``term.select``), an effect of the holder.
 */
export type TouchSelection =
  | { kind: 'none' }
  | { kind: 'caret'; at: { x: number; y: number } }
  | { kind: 'selected'; range: CellRange; anchor: CellRange; moving: boolean }

export type TouchSelectionEvent =
  /** A hold came to rest: ``word`` is the word under it, ``null`` on a blank cell. */
  | { type: 'hold'; word: CellRange | null; at: { x: number; y: number } }
  /** The holding finger, or a grabbed handle, is over ``cell``. */
  | { type: 'drag'; cell: Cell }
  /** A handle is picked up: the other end stays where it is. */
  | { type: 'grab'; end: 'start' | 'end' }
  /** The finger or the handle lifted. */
  | { type: 'release' }
  /** Select all: the whole buffer. */
  | { type: 'all'; range: CellRange }
  /** A tap, Copy, Add to chat, or xterm dropping its selection. */
  | { type: 'clear' }

export const NO_TOUCH_SELECTION: TouchSelection = { kind: 'none' }

const hold = (_: TouchSelection, e: Extract<TouchSelectionEvent, { type: 'hold' }>): TouchSelection =>
  e.word ? { kind: 'selected', range: e.word, anchor: e.word, moving: true } : { kind: 'caret', at: e.at }
const all = (_: TouchSelection, e: Extract<TouchSelectionEvent, { type: 'all' }>): TouchSelection =>
  ({ kind: 'selected', range: e.range, anchor: e.range, moving: false })
const keep = (s: TouchSelection) => s

export const touchSelectionMachine = defineMachine<TouchSelection, TouchSelectionEvent>('terminal touch selection', {
  none: {
    hold,
    all,
    clear: keep,
    // A hold on a blank cell that turned into a drag, or its release.
    drag: keep,
    release: keep,
  },
  caret: {
    hold,
    all,
    clear: () => NO_TOUCH_SELECTION,
    drag: keep,
    release: keep,
  },
  selected: {
    hold,
    all,
    drag: (s, e) => (s.moving ? { ...s, range: extendRange(s.anchor, e.cell) } : s),
    grab: (s, e) => {
      const fixed = e.end === 'start' ? s.range.end : s.range.start
      return { ...s, anchor: { start: fixed, end: fixed }, moving: true }
    },
    release: (s) => ({ ...s, moving: false }),
    clear: () => NO_TOUCH_SELECTION,
  },
})

export const touchSelectionStep = (s: TouchSelection, e: TouchSelectionEvent): TouchSelection => touchSelectionMachine.transition(s, e)
