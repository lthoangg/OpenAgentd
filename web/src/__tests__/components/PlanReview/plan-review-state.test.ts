/**
 * Where the plan stands with its reviewer, read from the plan: Approve is
 * offered only for a submitted revision that waits for the user ("Needs
 * you"), never for a draft or a withdrawn plan.
 */
import { describe, expect, it } from 'bun:test'
import type { SessionPlan } from '@/api/types'
import { planApprovable, planDraftId, planReviewTarget } from '@/components/PlanReview/plan-review-state'
import { planSubmitted } from '@/lib/plan'

const PLAN: SessionPlan = { content: '# P', updated_at: '', revision: 4, approved_revision: null, review: { state: 'in_review', revision: 4 } }

describe('plan review state', () => {
  it('offers Approve only for a submitted revision not approved yet', () => {
    expect(planApprovable(PLAN)).toBe(true)
    expect(planApprovable({ ...PLAN, review: { state: 'drafting', revision: null } })).toBe(false)
    expect(planApprovable({ ...PLAN, review: { state: 'changes_requested', revision: 4 } })).toBe(false)
    expect(planApprovable({ ...PLAN, approved_revision: 3 })).toBe(true)
    expect(planApprovable({ ...PLAN, approved_revision: 4 })).toBe(false)
    expect(planApprovable(null)).toBe(false)
    expect(planApprovable({ ...PLAN, revision: undefined })).toBe(false)
  })

  it('says only a submitted plan waits for the user', () => {
    expect(planSubmitted(PLAN)).toBe(true)
    expect(planSubmitted({ ...PLAN, review: { state: 'changes_requested', revision: 4 } })).toBe(false)
    expect(planSubmitted({ ...PLAN, review: undefined })).toBe(false)
  })

  it('targets the current revision, with one draft per session', () => {
    expect(planReviewTarget(PLAN, 's1', false)).toEqual({ id: planDraftId('s1'), sessionId: 's1', revision: 4, submitted: true, agentWorking: false })
    expect(planReviewTarget({ ...PLAN, revision: 5 }, 's1', true)?.id).toBe(planDraftId('s1'))
    expect(planReviewTarget(PLAN, null, false)).toBeNull()
    expect(planReviewTarget({ ...PLAN, approved_revision: 4 }, 's1', false)).toBeNull()
  })
})
