import { describe, expect, it } from 'bun:test'
import type { SessionGoal, SessionPlan } from '@/api/types'
import { workStatusLabel } from '@/lib/work'

const PLAN: SessionPlan = {
  content: '# Ship it\n\n## Done when\n\nIt ships.',
  updated_at: '2026-10-24T00:00:00Z',
  revision: 1,
  approved_revision: 1,
  done_when: 'It ships.',
}

function goal(overrides: Partial<SessionGoal> = {}): SessionGoal {
  return {
    id: 'g1', session_id: 's1', objective: 'It ships.', status: 'active', pause_reason: null, detail: null,
    max_turns: 50, turns_used: 6, tokens_used: 0, active_seconds: 0, rejected_claims: 0,
    created_at: '2026-10-24T00:00:00Z', updated_at: '2026-10-24T00:00:00Z', ended_at: null,
    ...overrides,
  }
}

describe('workStatusLabel', () => {
  it('folds the goal that runs the plan into one line', () => {
    expect(workStatusLabel(PLAN, false, { goal: goal() })).toBe('Approved · Running')
    expect(workStatusLabel(PLAN, false, { goal: goal({ status: 'paused', pause_reason: 'turn_limit' }) })).toBe('Approved · Paused: turn limit')
    expect(workStatusLabel(PLAN, false, { goal: goal({ status: 'paused', pause_reason: 'blocked' }) })).toBe('Approved · Blocked')
    expect(workStatusLabel(PLAN, false, { goal: goal({ status: 'achieved' }) })).toBe('Done')
  })

  it("is the plan's own status without a goal on it", () => {
    expect(workStatusLabel(PLAN, false)).toBe('Approved')
    expect(workStatusLabel(PLAN, true)).toBe('Needs you')
    expect(workStatusLabel({ ...PLAN, approved_revision: null }, false)).toBe('Draft')
    // A goal for some other objective does not run this plan.
    expect(workStatusLabel(PLAN, false, { goal: goal({ objective: 'Something else' }) })).toBe('Approved')
  })
})
