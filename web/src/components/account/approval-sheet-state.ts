import type { ApprovalView } from '@/api/cloud'
import { defineMachine } from '@/utils/machine'

/**
 * One approval of a device that signed in (``ApprovalSheet``), from opening
 * the sheet to the device being added or refused.
 *
 * - ``idle``: the sheet is mounted, nothing asked yet.
 * - ``starting``: ``begin`` is out; the other device's code is not here yet.
 * - ``awaiting_code``: its code is on screen; the person compares it.
 * - ``confirming``: Add was pressed (Face ID, Touch ID, the request).
 * - ``added`` / ``rejected``: the end. Closing then changes nothing.
 * - ``rejecting``: "Don't match", or the sheet closed, sent a reject.
 *
 * A call in flight (``confirming``, ``rejecting``) decides by itself, so
 * Close waits for it (``isApprovalBusy``): the sheet stays, and a confirm that fails leaves it
 * open for another try or a Close that rejects. An approval is never left
 * open on the server by a sheet that went away.
 */
export type ApprovalRest = { kind: 'starting' } | { kind: 'awaiting_code'; view: ApprovalView }
export type ApprovalSheetState =
  | { kind: 'idle' }
  | ApprovalRest
  | { kind: 'confirming'; view: ApprovalView }
  /** ``back``: where a failed reject returns to. */
  | { kind: 'rejecting'; back: ApprovalRest }
  | { kind: 'added' }
  | { kind: 'rejected' }

export type ApprovalSheetEvent =
  | { type: 'start' }
  | { type: 'began'; view: ApprovalView }
  | { type: 'confirm' }
  | { type: 'confirmed' }
  | { type: 'confirmFailed' }
  /** "Don't match", or the sheet closing before an answer. */
  | { type: 'reject' }
  | { type: 'rejected' }
  | { type: 'rejectFailed' }

export const IDLE_SHEET: ApprovalSheetState = { kind: 'idle' }

export const approvalSheetMachine = defineMachine<ApprovalSheetState, ApprovalSheetEvent>('approval sheet', {
  idle: { start: () => ({ kind: 'starting' }) },
  starting: {
    began: (_, e) => ({ kind: 'awaiting_code', view: e.view }),
    reject: (s) => ({ kind: 'rejecting', back: s }),
  },
  awaiting_code: {
    confirm: (s) => ({ kind: 'confirming', view: s.view }),
    reject: (s) => ({ kind: 'rejecting', back: s }),
  },
  confirming: {
    confirmed: () => ({ kind: 'added' }),
    confirmFailed: (s) => ({ kind: 'awaiting_code', view: s.view }),
  },
  rejecting: {
    rejected: () => ({ kind: 'rejected' }),
    rejectFailed: (s) => s.back,
    // The code arrived while the reject was out: a failed reject lands on it.
    began: (_, e) => ({ kind: 'rejecting', back: { kind: 'awaiting_code', view: e.view } }),
  },
  added: {},
  rejected: {},
})

/** A call is in flight; the buttons and the roles are off. */
export const isApprovalBusy = (s: ApprovalSheetState): boolean => s.kind === 'confirming' || s.kind === 'rejecting'

/** The code to compare, once the other device showed it. */
export function approvalView(s: ApprovalSheetState): ApprovalView | null {
  if (s.kind === 'awaiting_code' || s.kind === 'confirming') return s.view
  if (s.kind === 'rejecting') return s.back.kind === 'awaiting_code' ? s.back.view : null
  return null
}

/** Closing now rejects the request: it was neither added nor refused, and nothing is in flight. */
export const closeRejects = (s: ApprovalSheetState): boolean => s.kind === 'starting' || s.kind === 'awaiting_code'
