import { beforeEach, describe, expect, test } from 'bun:test'
import type { SessionPlanRevision } from '@/api/types'
import {
  diffBase,
  diffCounts,
  closePlanChanges,
  showPlanChanges,
  usePlanChangesView,
} from '@/components/PlanReview/plan-revisions'
import { diffLines } from '@/components/ToolCall/diffUtils'

function rev(revision: number, extra: Partial<SessionPlanRevision> = {}): SessionPlanRevision {
  return { revision, author: 'agent', at: '2026-12-10T00:00:00Z', submitted: false, approved: false, ...extra }
}

describe('diffBase', () => {
  test('compares with the last revision the user was asked to review', () => {
    const kept = [rev(1, { submitted: true }), rev(2), rev(3), rev(4, { submitted: true })]
    expect(diffBase(kept, 4)).toBe(1)
  })

  test('an approved revision counts as reviewed', () => {
    const kept = [rev(1, { submitted: true }), rev(2, { author: 'user', approved: true }), rev(3)]
    expect(diffBase(kept, 3)).toBe(2)
  })

  test('with nothing reviewed before it, compares with the previous kept revision', () => {
    expect(diffBase([rev(2), rev(3), rev(5)], 5)).toBe(3)
  })

  test('a plan whose earlier revisions were not kept has no base', () => {
    expect(diffBase([rev(7)], 7)).toBeNull()
    expect(diffBase([], 3)).toBeNull()
  })
})

describe('diffCounts', () => {
  test('counts added and removed lines', () => {
    expect(diffCounts(diffLines('a\nb\nc', 'a\nB\nc\nd'))).toEqual({ added: 2, removed: 1 })
  })
})

describe('the Changes view of a session', () => {
  beforeEach(() => usePlanChangesView.setState({ bySession: {} }))

  test('opens on the asked revisions and closes back to the plan', () => {
    showPlanChanges('s1', { from: 2, to: 4 })
    expect(usePlanChangesView.getState().bySession.s1).toEqual({ from: 2, to: 4 })
    expect(usePlanChangesView.getState().bySession.s2).toBeUndefined()
    closePlanChanges('s1')
    expect(usePlanChangesView.getState().bySession.s1).toBeUndefined()
  })
})
