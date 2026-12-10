/**
 * An approval sent from the Plan tab shows in the transcript as one line on
 * the user's side, not as the instruction text the agent reads.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PlanApprovalRow, planDecisionOf } from '@/components/PlanReview/PlanApprovalRow'
import { APP_EVENTS } from '@/lib/app-events'

afterEach(cleanup)

describe('PlanApprovalRow', () => {
  it('reads the decision a message carries', () => {
    expect(planDecisionOf({ plan_decision: { decision: 'approve', revision: 4, keep_going: true } })).toEqual({ decision: 'approve', revision: 4, keepGoing: true })
    expect(planDecisionOf({ plan_decision: { decision: 'changes', revision: 2 } })).toEqual({ decision: 'changes', revision: 2, keepGoing: false })
    expect(planDecisionOf({ plan_decision: { decision: 'approve' } })).toBeNull()
    expect(planDecisionOf({ plan_decision: { decision: 'maybe', revision: 1 } })).toBeNull()
    expect(planDecisionOf({})).toBeNull()
    expect(planDecisionOf(undefined)).toBeNull()
  })

  it('names the approved revision, says when it keeps going, and opens the plan', () => {
    const opened = mock(() => {})
    window.addEventListener(APP_EVENTS.openPlan, opened)
    try {
      render(<PlanApprovalRow revision={4} keepGoing />)
      const row = screen.getByRole('button')
      expect(row.textContent).toBe('Approved · plan revision 4 · keep going')
      fireEvent.click(row)
      expect(opened).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(APP_EVENTS.openPlan, opened)
    }
  })
})
