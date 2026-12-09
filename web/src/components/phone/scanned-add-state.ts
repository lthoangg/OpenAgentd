import type { Roles } from '@/api/cloud'
import type { InviteCandidate, InvitePoll } from '@/api/phone-cloud'
import { defineMachine } from '@/utils/machine'

/**
 * What the phone's add-a-scanned-device sheet knows from looking at the
 * offered code (`AddScannedSheet`): nobody yet, one device to add, or the
 * code over. The offer and the Add itself are mutations the sheet reads.
 *
 * - The person's choices (roles, can add devices) belong to one device:
 *   a different enrollment id starts them fresh, so a choice made for one
 *   device is never sent for another.
 * - `pollError` is the last look that failed; the next look that answers
 *   clears it, so one network blip does not keep Add disabled.
 */
export type ScannedAdd =
  | { kind: 'waiting'; pollError: string | null }
  | { kind: 'candidate'; candidate: InviteCandidate; roles: Roles | null; approver: boolean | null; pollError: string | null }
  /** The code ended (timed out, or answered twice) before anyone was added. */
  | { kind: 'ended' }

export type ScannedAddEvent =
  | { type: 'polled'; result: InvitePoll }
  | { type: 'pollFailed'; message: string }
  | { type: 'roles'; roles: Roles }
  | { type: 'approver'; approver: boolean }

export const SCANNED_WAITING: ScannedAdd = { kind: 'waiting', pollError: null }

function onPolled(state: ScannedAdd, result: InvitePoll): ScannedAdd {
  if (result.state === 'waiting') return SCANNED_WAITING
  if (result.state === 'candidate') {
    const same = state.kind === 'candidate' && state.candidate.enrollment_id === result.candidate.enrollment_id
    return same
      ? { ...state, candidate: result.candidate, pollError: null }
      : { kind: 'candidate', candidate: result.candidate, roles: null, approver: null, pollError: null }
  }
  return { kind: 'ended' }
}

export const scannedAddMachine = defineMachine<ScannedAdd, ScannedAddEvent>('scanned add', {
  waiting: {
    polled: (s, e) => onPolled(s, e.result),
    pollFailed: (s, e) => ({ ...s, pollError: e.message }),
  },
  candidate: {
    polled: (s, e) => onPolled(s, e.result),
    pollFailed: (s, e) => ({ ...s, pollError: e.message }),
    roles: (s, e) => ({ ...s, roles: e.roles }),
    approver: (s, e) => ({ ...s, approver: e.approver }),
  },
  // Looking stops once the code ends; a look already on its way changes nothing.
  ended: {
    polled: (s) => s,
    pollFailed: (s) => s,
  },
})

export const scannedAddStep = (state: ScannedAdd, event: ScannedAddEvent) => scannedAddMachine.transition(state, event)

/** The roles Add sends: the person's choice, else what the device asked for. */
export function chosenRoles(state: ScannedAdd): { asked: Roles; chosen: Roles } | null {
  if (state.kind !== 'candidate') return null
  const asked = { server: state.candidate.server ?? false, client: state.candidate.client ?? false }
  return { asked, chosen: state.roles ?? asked }
}
