import { defineMachine } from '@/utils/machine'

/**
 * The connection strip's ways off a lost server (``ConnectionBanner``):
 * starting the built-in server ("Start it", "Use this computer"), or the
 * server picker, which a start that fails opens too.
 *
 * The picker outlives the strip, so reconnecting mid-edit does not close it.
 * A start that answers while the picker is up changes nothing on screen: a
 * success reloads the app either way (the caller's effect).
 */
export type ConnectionSwitch = { kind: 'idle' } | { kind: 'starting' } | { kind: 'picking' }

export type ConnectionSwitchEvent =
  | { type: 'start' }
  | { type: 'started' }
  /** The person closed the shell's own prompt: back to the strip as it was. */
  | { type: 'start_cancelled' }
  | { type: 'start_failed' }
  | { type: 'pick' }
  | { type: 'close' }

export const CONNECTION_IDLE: ConnectionSwitch = { kind: 'idle' }

const idle = (): ConnectionSwitch => CONNECTION_IDLE
const picking = (): ConnectionSwitch => ({ kind: 'picking' })
/** A start's answer after the picker opened over it. */
const late = (s: ConnectionSwitch): ConnectionSwitch => s

export const connectionSwitchMachine = defineMachine<ConnectionSwitch, ConnectionSwitchEvent>('connection switch', {
  idle: {
    start: () => ({ kind: 'starting' }),
    pick: picking,
  },
  starting: {
    started: idle,
    start_cancelled: idle,
    start_failed: picking,
    // Switch computer stays offered while it starts.
    pick: picking,
  },
  picking: {
    close: idle,
    started: late,
    start_cancelled: late,
    start_failed: late,
  },
})

export const connectionSwitchStep = (s: ConnectionSwitch, e: ConnectionSwitchEvent): ConnectionSwitch =>
  connectionSwitchMachine.transition(s, e)
