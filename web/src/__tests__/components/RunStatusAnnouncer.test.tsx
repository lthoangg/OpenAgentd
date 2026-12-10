import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { SessionPlan } from '@/api/types'

let plan: SessionPlan | null = null
mock.module('@/queries/useSessionPlanQuery', () => ({ useSessionPlanQuery: () => ({ data: { plan } }) }))

const { RunStatusAnnouncer } = await import('@/components/RunStatusAnnouncer')
const { useAgentStore } = await import('@/stores/useAgentStore')
const { runOf } = await import('@/stores/useAgentStore/run-state')
const { questionCardOf } = await import('@/stores/useAgentStore/question-state')

const question = {
  id: 'q1',
  sessionId: 's1',
  toolCallId: 'c1',
  questions: [{ question: 'Which branch?', header: 'Branch', options: [], multiple: false }],
}

beforeEach(() => {
  plan = null
  useAgentStore.setState({ sessionId: 's1', sessionRun: runOf(false), questionCard: questionCardOf(null) })
})
afterEach(cleanup)

describe('RunStatusAnnouncer', () => {
  it('says nothing on first render', () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    render(<RunStatusAnnouncer />)
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('announces when the agent starts and finishes a turn', () => {
    render(<RunStatusAnnouncer />)
    act(() => useAgentStore.setState({ sessionRun: runOf(true) }))
    expect(screen.getByRole('status').textContent).toBe('Agent is working')
    act(() => useAgentStore.setState({ sessionRun: runOf(false) }))
    expect(screen.getByRole('status').textContent).toBe('Turn finished')
  })

  it('announces a question that needs the user', () => {
    render(<RunStatusAnnouncer />)
    act(() => useAgentStore.setState({ questionCard: questionCardOf(question) }))
    expect(screen.getByRole('status').textContent).toBe('Needs you: Which branch?')
  })

  it('announces a plan the turn ended on, once the agent stops', () => {
    plan = { content: '# P', updated_at: '', revision: 3, approved_revision: null, review: { state: 'in_review', revision: 3 } }
    useAgentStore.setState({ sessionRun: runOf(true) })
    render(<RunStatusAnnouncer />)
    act(() => useAgentStore.setState({ sessionRun: runOf(false) }))
    expect(screen.getByRole('status').textContent).toBe('Needs you · plan rev 3')
  })

  it('stays quiet when switching to another session', () => {
    render(<RunStatusAnnouncer />)
    act(() => useAgentStore.setState({ sessionId: 's2', sessionRun: runOf(true) }))
    expect(screen.getByRole('status').textContent).toBe('')
  })
})
