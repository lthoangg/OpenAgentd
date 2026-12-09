/**
 * On a phone the plan's status is the canvas bar's subtitle, not a toolbar
 * row of the Plan tab: "rev N · <the words every waiting plan uses>".
 */
import { describe, expect, it } from 'bun:test'
import { planBarStatus } from '@/components/PlanReview/plan-bar-status'
import type { SessionPlan } from '@/api/types'

const PLAN = { content: '# Ship it', updated_at: '2026-01-01T00:00:00Z', revision: 2, approved_revision: null } as SessionPlan

describe('planBarStatus', () => {
  it('names the revision and Needs you while the review waits', () => {
    expect(planBarStatus(PLAN, true, null)).toBe('rev 2 · Needs you')
  })

  it('says Draft before a review, Approved once approved', () => {
    expect(planBarStatus(PLAN, false, null)).toBe('rev 2 · Draft')
    expect(planBarStatus({ ...PLAN, approved_revision: 2 }, false, null)).toBe('rev 2 · Approved')
  })

  it('drops the revision a v2 server does not have', () => {
    expect(planBarStatus({ ...PLAN, revision: undefined }, true, null)).toBe('Needs you')
  })
})
