/**
 * A change the Local network card (``NetworkAccessCard``) sent: access on or
 * off, or a new key (``web/src/AGENTS.md`` → State machines). While one is
 * out, the switch, the port and the key's buttons wait.
 *
 * Only one goes out at a time: every control that sends one is disabled
 * while ``changing``.
 */
import { defineMachine } from '@/utils/machine'

export type NetworkChange = { kind: 'idle' } | { kind: 'changing' }

export type NetworkChangeEvent = { type: 'send' } | { type: 'settle' }

export const CHANGE_IDLE: NetworkChange = { kind: 'idle' }

export const networkChangeMachine = defineMachine<NetworkChange, NetworkChangeEvent>('network access change', {
  idle: { send: () => ({ kind: 'changing' }) },
  changing: { settle: () => CHANGE_IDLE },
})

export const networkChangeStep = (s: NetworkChange, e: NetworkChangeEvent): NetworkChange => networkChangeMachine.transition(s, e)

/** A change is out. */
export const isChanging = (s: NetworkChange): boolean => s.kind === 'changing'
