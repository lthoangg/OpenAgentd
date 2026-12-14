/**
 * Coming back (``PreviewTabView``'s ``recover``): after the app was in the
 * background, one try at a time to ensure the listener and judge the frame.
 * A try that never settles (a listener request that hangs) is given up at
 * its deadline, so the next coming back can try again; the given-up try
 * finds itself superseded and stops.
 */
import { defineMachine } from '@/utils/machine'

export type PreviewRecovery =
  | { kind: 'idle'; last: number }
  | { kind: 'recovering'; attempt: number }

export type PreviewRecoveryEvent =
  | { type: 'begin' }
  /** The try ``attempt`` ended, however it ended. */
  | { type: 'finished'; attempt: number }
  /** The deadline of try ``attempt`` passed. */
  | { type: 'expired'; attempt: number }

export const RECOVERY_IDLE: PreviewRecovery = { kind: 'idle', last: 0 }

export const previewRecoveryMachine = defineMachine<PreviewRecovery, PreviewRecoveryEvent>('preview recovery', {
  idle: {
    begin: (s) => ({ kind: 'recovering', attempt: s.last + 1 }),
    // A try given up at its deadline that ends later, or a deadline that
    // fires after its try ended: nothing to do.
    finished: (s) => s,
    expired: (s) => s,
  },
  recovering: {
    finished: (s, e) => (e.attempt === s.attempt ? { kind: 'idle', last: s.attempt } : s),
    expired: (s, e) => (e.attempt === s.attempt ? { kind: 'idle', last: s.attempt } : s),
  },
})

/** Whether try ``attempt`` is still the one under way (not ended, not given up). */
export const isCurrentRecovery = (s: PreviewRecovery, attempt: number): boolean => s.kind === 'recovering' && s.attempt === attempt
