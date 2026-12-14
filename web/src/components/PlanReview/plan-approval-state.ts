/**
 * One approval of the plan at a time (``usePlanDecision``): idle until
 * Approve, submitting while the server takes it, failed with what to say
 * when it refused. Held in a ref, so a second tap before React re-renders
 * finds the first one out.
 */
import { defineMachine } from '@/utils/machine'

export type PlanApproval =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'failed'; error: string; errorDetail: string | null }

export type PlanApprovalEvent =
  | { type: 'submit' }
  | { type: 'approved' }
  | { type: 'refused'; error: string; errorDetail: string | null }

export const APPROVAL_IDLE: PlanApproval = { kind: 'idle' }

const submit = (): PlanApproval => ({ kind: 'submitting' })

export const planApprovalMachine = defineMachine<PlanApproval, PlanApprovalEvent>('plan approval', {
  idle: { submit },
  submitting: {
    approved: () => APPROVAL_IDLE,
    refused: (_, e) => ({ kind: 'failed', error: e.error, errorDetail: e.errorDetail }),
  },
  failed: { submit },
})
