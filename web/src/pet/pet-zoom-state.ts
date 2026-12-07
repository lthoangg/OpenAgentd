import { defineMachine } from '@/utils/machine'

import { ZOOM_DASHES } from './motion'

/**
 * A bout of zoomies (``Pet``): dashing back and forth ``ZOOM_DASHES`` times,
 * then standing a while panting.
 *
 * - ``none``: no bout.
 * - ``run``: dashing; ``dashes`` is how many are left, this one included.
 * - ``pant``: the bout is over; it pants for ``PANT_MS``, then sits.
 *
 * ``due`` is a finished turn's request for a bout, in every state: it starts
 * one once nothing holds the pet (a bubble, a hop, a drag, a running agent),
 * and survives a bout already under way. Any start clears it.
 *
 * The pet holds this in a ref, because its walk loop reads the dashes left
 * between frames; the timers (a chaotic pet's random start, the pant) are
 * effects keyed to the state.
 */
export type PetZoom =
  | { kind: 'none'; due: boolean }
  | { kind: 'run'; dashes: number; due: boolean }
  | { kind: 'pant'; due: boolean }

export type PetZoomEvent =
  /** A finished turn asks for a bout (Settings → movement says it may). */
  | { type: 'due' }
  /** A bout starts: on its own (chaotic), or the one a turn asked for. */
  | { type: 'start' }
  /** One dash reached its end. */
  | { type: 'dash' }
  /** The panting is over. */
  | { type: 'rest' }
  /** A turn started: it goes back to work, and a bout under way ends. */
  | { type: 'work' }
  /** The asked-for bout will not come (motion reduced, or the setting no longer wants it). */
  | { type: 'forget' }

export const NO_ZOOM: PetZoom = { kind: 'none', due: false }

export const petZoomMachine = defineMachine<PetZoom, PetZoomEvent>('pet zoom', {
  none: {
    due: () => ({ kind: 'none', due: true }),
    start: () => ({ kind: 'run', dashes: ZOOM_DASHES, due: false }),
    // A turn starting with no bout under way: nothing to end.
    work: (s) => s,
    forget: () => NO_ZOOM,
  },
  run: {
    due: (s) => ({ ...s, due: true }),
    dash: (s) => (s.dashes > 1 ? { ...s, dashes: s.dashes - 1 } : { kind: 'pant', due: s.due }),
    work: (s) => ({ kind: 'none', due: s.due }),
  },
  pant: {
    due: (s) => ({ ...s, due: true }),
    rest: (s) => ({ kind: 'none', due: s.due }),
    work: (s) => ({ kind: 'none', due: s.due }),
  },
})

/** The pose input: running about, panting, or neither. */
export const zoomPhase = (s: PetZoom): 'run' | 'pant' | null => (s.kind === 'none' ? null : s.kind)
