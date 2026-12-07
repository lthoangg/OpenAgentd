import { defineMachine } from '@/utils/machine'

/**
 * Let it add devices, in a computer's Details (``AccountComputerRows``):
 * the request, and why the last one failed. The failure stays until the
 * next try, as the Details of another computer show the same line.
 */
export type ApproverPromotion = { kind: 'idle' } | { kind: 'promoting' } | { kind: 'failed'; error: string }

export type ApproverPromotionEvent = { type: 'promote' } | { type: 'promoted' } | { type: 'failed'; error: string }

export const PROMOTION_IDLE: ApproverPromotion = { kind: 'idle' }

const promote = (): ApproverPromotion => ({ kind: 'promoting' })

export const approverPromotionMachine = defineMachine<ApproverPromotion, ApproverPromotionEvent>('approver promotion', {
  idle: { promote },
  failed: { promote },
  promoting: {
    promoted: () => PROMOTION_IDLE,
    failed: (_s, e) => ({ kind: 'failed', error: e.error }),
  },
})
