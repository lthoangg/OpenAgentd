import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import { APPROVAL_IDLE, planApprovalMachine as m } from '@/components/PlanReview/plan-approval-state'

describe('plan approval', () => {
  it('one approval at a time; a refusal says why and may be tried again', () => {
    const out = m.transition(APPROVAL_IDLE, { type: 'submit' })
    expect(m.can(out, { type: 'submit' })).toBe(false)
    expect(() => m.transition(out, { type: 'submit' })).toThrow(IllegalTransition)
    expect(m.transition(out, { type: 'approved' })).toBe(APPROVAL_IDLE)
    const failed = m.transition(out, { type: 'refused', error: 'no', errorDetail: '409' })
    expect(failed).toEqual({ kind: 'failed', error: 'no', errorDetail: '409' })
    expect(m.transition(failed, { type: 'submit' }).kind).toBe('submitting')
  })

  it('an answer with no approval out is a bug', () => {
    expect(() => m.transition(APPROVAL_IDLE, { type: 'approved' })).toThrow(IllegalTransition)
  })
})
