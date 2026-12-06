import { defineMachine } from '@/utils/machine'

/**
 * Stop with esc esc (design/redesign.md → Stage keys): while a run goes, the
 * first esc arms Stop and the composer says "esc again to stop" for two
 * seconds; a second esc in that time stops the run. An open menu takes the
 * esc first (the keyboard dispatcher closes the top layer), so this only
 * sees an esc nothing else wanted.
 *
 * ``seq`` numbers each arming, so the timer started for one arming cannot
 * disarm a later one.
 */
export type StopKey =
  | { kind: 'idle'; seq: number }
  | { kind: 'armed'; seq: number }

export type StopKeyEvent =
  /** esc, while a run can be stopped. */
  | { type: 'press' }
  /** The two seconds of the arming ``seq`` ran out. */
  | { type: 'expire'; seq: number }
  /** Nothing to stop any more (the run ended), or the user typed. */
  | { type: 'cancel' }

export const STOP_KEY_IDLE: StopKey = { kind: 'idle', seq: 0 }

/** How long the first esc keeps Stop armed. */
export const STOP_KEY_WINDOW_MS = 2000

export const stopKeyMachine = defineMachine<StopKey, StopKeyEvent>('stop key', {
  idle: {
    press: (s) => ({ kind: 'armed', seq: s.seq + 1 }),
    // A timer that fires after a second esc or a cancel already disarmed it.
    expire: (s) => s,
    cancel: (s) => s,
  },
  armed: {
    // The second esc: the caller stops the run (``pressStops``).
    press: (s) => ({ kind: 'idle', seq: s.seq }),
    // Only the timer of this arming disarms it; an older one is stale.
    expire: (s, e) => (e.seq === s.seq ? { kind: 'idle', seq: s.seq } : s),
    cancel: (s) => ({ kind: 'idle', seq: s.seq }),
  },
})

export const stopKeyStep = (s: StopKey, e: StopKeyEvent): StopKey => stopKeyMachine.transition(s, e)

/** An esc now stops the run: Stop is armed. */
export const pressStops = (s: StopKey): boolean => s.kind === 'armed'

/** The composer shows "esc again to stop". */
export const showsStopHint = (s: StopKey): boolean => s.kind === 'armed'
