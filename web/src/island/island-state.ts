import { defineMachine } from '@/utils/machine'

/**
 * The pill's way in and out of the notch (``Island``), and whether a click
 * opened its list.
 *
 * - ``hidden``: no canvas; the pill is the notch.
 * - ``entering``: the canvas is up with the pill still notch-sized; it grows
 *   out after ``ENTER_DELAY_MS`` (``entered``).
 * - ``open``: the pill is out of the notch.
 * - ``closing``: the pill shrinks back in; the canvas stays up until it has
 *   (``exited`` after ``EXIT_MS``).
 *
 * ``pinned`` is a list opened by a click on the pill: it only exists while
 * the pill is on its way out or out, so a pill that goes away forgets it.
 * The island moves this state in render when what it shows starts or stops
 * needing the pill (``show``, ``hide``), so the canvas is never asked to
 * hide for one frame on the way to shrinking. The timers are effects keyed
 * to the state they were started for.
 */
export type IslandPresence =
  | { kind: 'hidden' }
  | { kind: 'entering'; pinned: boolean }
  | { kind: 'open'; pinned: boolean }
  | { kind: 'closing' }

export type IslandPresenceEvent =
  /** Something needs the pill. */
  | { type: 'show' }
  /** Nothing needs it any more. */
  | { type: 'hide' }
  /** The canvas has been up long enough: grow out. */
  | { type: 'entered' }
  /** The shrink is over: let the canvas go. */
  | { type: 'exited' }
  /** A click on the pill opens its list. */
  | { type: 'pin' }
  /** A click closes it again, or the pointer stayed away. */
  | { type: 'unpin' }

export const ISLAND_HIDDEN: IslandPresence = { kind: 'hidden' }

/** A click on a pill that is not out, or on its way, changes nothing: it is shrinking away or gone. */
const ignore = (s: IslandPresence): IslandPresence => s

export const islandPresenceMachine = defineMachine<IslandPresence, IslandPresenceEvent>('island presence', {
  hidden: {
    show: () => ({ kind: 'entering', pinned: false }),
    pin: ignore,
    unpin: ignore,
  },
  entering: {
    entered: (s) => ({ kind: 'open', pinned: s.pinned }),
    hide: () => ({ kind: 'closing' }),
    pin: (s) => ({ ...s, pinned: true }),
    unpin: (s) => ({ ...s, pinned: false }),
  },
  open: {
    hide: () => ({ kind: 'closing' }),
    pin: (s) => ({ ...s, pinned: true }),
    unpin: (s) => ({ ...s, pinned: false }),
  },
  closing: {
    exited: () => ISLAND_HIDDEN,
    // Wanted again mid-shrink: the canvas is still up, so it grows straight back out.
    show: () => ({ kind: 'entering', pinned: false }),
    pin: ignore,
    unpin: ignore,
  },
})

export const islandPresenceStep = (s: IslandPresence, e: IslandPresenceEvent): IslandPresence => islandPresenceMachine.transition(s, e)

/** The canvas is up (the shell keeps the window on screen). */
export const canvasUp = (s: IslandPresence): boolean => s.kind !== 'hidden'

/** The pill is out of the notch, at the size its mode asks for. */
export const pillOut = (s: IslandPresence): boolean => s.kind === 'open'

/** The list is open because of a click. */
export const listPinned = (s: IslandPresence): boolean => (s.kind === 'entering' || s.kind === 'open') && s.pinned

/** Whether the pill is wanted, as this state sees it: the island moves it when that disagrees with what it shows. */
export const wantsPill = (s: IslandPresence): boolean => s.kind === 'entering' || s.kind === 'open'
