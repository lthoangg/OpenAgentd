import { defineMachine } from '@/utils/machine'

/**
 * Sign out, from the only device that can add devices (``SignOutDialog``):
 * "Let it add devices" hands that to the next device first. The request,
 * and why the last one failed; closing the dialog forgets the failure. The
 * dialog does not close while the request runs.
 */
export type Handover = { kind: 'idle' } | { kind: 'promoting' } | { kind: 'failed'; error: string }

export type HandoverEvent = { type: 'promote' } | { type: 'promoted' } | { type: 'failed'; error: string } | { type: 'close' }

export const HANDOVER_IDLE: Handover = { kind: 'idle' }

const promote = (): Handover => ({ kind: 'promoting' })

export const handoverMachine = defineMachine<Handover, HandoverEvent>('approver handover', {
  idle: { promote, close: (s) => s },
  failed: { promote, close: () => HANDOVER_IDLE },
  promoting: {
    promoted: () => HANDOVER_IDLE,
    failed: (_s, e) => ({ kind: 'failed', error: e.error }),
  },
})
