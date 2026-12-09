/** Where a session plan stands, read with the goal that runs it. */
import { describe, expect, it } from 'bun:test'
import type { SessionGoal, SessionPlan } from '@/api/types'
import { planStatus, planStatusTone, planTitle } from '@/lib/plan'

const PLAN: SessionPlan = {
  content: '# Ship it\n\n## Done when\n\nIt ships.',
  updated_at: '2026-10-24T00:00:00Z',
  revision: 2,
  approved_revision: 2,
  done_when: 'It ships.',
}

function goal(overrides: Partial<SessionGoal> = {}): SessionGoal {
  return {
    id: 'g1', session_id: 's1', objective: 'It ships.', status: 'active', pause_reason: null, detail: null,
    max_turns: 50, turns_used: 2, tokens_used: 0, active_seconds: 0, rejected_claims: 0,
    created_at: '2026-10-24T00:00:00Z', updated_at: '2026-10-24T00:00:00Z', ended_at: null,
    ...overrides,
  }
}

describe('planStatus', () => {
  it('reads review, draft, approved and changed since approval from the revisions', () => {
    expect(planStatus(PLAN, true)).toBe('review')
    expect(planStatus({ ...PLAN, approved_revision: null }, false)).toBe('draft')
    expect(planStatus(PLAN, false)).toBe('approved')
    expect(planStatus({ ...PLAN, approved_revision: 1 }, false)).toBe('changed')
  })

  it('is done once the goal that runs it is achieved, and approved while it runs', () => {
    expect(planStatus(PLAN, false, { goal: goal() })).toBe('approved')
    expect(planStatus(PLAN, false, { goal: goal({ status: 'achieved' }) })).toBe('done')
  })

  it('ignores a goal with another objective', () => {
    const other = goal({ objective: 'Something else.', status: 'achieved' })
    expect(planStatus(PLAN, false, { goal: other })).toBe('approved')
  })
})

describe('planStatusTone', () => {
  // The Plan tab, the Result tab and the plan row once coloured one status three ways.
  // Only Ready and Connected are green state chips (design/rulebook.md →
  // Status): approved and done are quiet.
  it('gives each plan status one chip tone', () => {
    expect(planStatusTone('review')).toBe('warning')
    expect(planStatusTone('approved')).toBe('neutral')
    expect(planStatusTone('done')).toBe('neutral')
    expect(planStatusTone('changed')).toBe('neutral')
    expect(planStatusTone('draft')).toBe('neutral')
  })
})

describe('planTitle', () => {
  it("reads the plan's first `# ` heading, if it has one", () => {
    expect(planTitle('Intro\n\n# Ship it\n\n## Approach')).toBe('Ship it')
    expect(planTitle('## Only a section\n\nText')).toBeNull()
    expect(planTitle('')).toBeNull()
  })
})
