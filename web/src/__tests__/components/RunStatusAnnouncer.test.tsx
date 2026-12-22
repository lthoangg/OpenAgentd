import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import type { SessionPlan } from '@/api/types'

let plan: SessionPlan | null = null
mock.module('@/queries/useSessionPlanQuery', () => ({ useSessionPlanQuery: () => ({ data: { plan } }) }))

const { RunStatusAnnouncer } = await import('@/components/RunStatusAnnouncer')
const { useAgentStore } = await import('@/stores/useAgentStore')
const { runOf } = await import('@/stores/useAgentStore/run-state')
const { useApprovalStore } = await import('@/stores/useApprovalStore')
const { questionCardOf } = await import('@/stores/useAgentStore/question-state')

const approval = (id: string, subject: string) => ({ approval_id: id, session_id: 's1', tool: 'shell', subject })

const question = {
  id: 'q1',
  sessionId: 's1',
  toolCallId: 'c1',
  questions: [{ question: 'Which branch?', header: 'Branch', options: [], multiple: false }],
}

beforeEach(() => {
  plan = null
  useApprovalStore.setState({ open: {} })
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

  it('announces each tool call that waits for approval, by what it would run', () => {
    render(<RunStatusAnnouncer />)
    act(() => useApprovalStore.getState().requested(approval('a1', 'git push origin main\nsecond line')))
    expect(screen.getByRole('status').textContent).toBe('Needs you: Allow shell command? git push origin main')
    act(() => useApprovalStore.getState().resolved({ session_id: 's1', approval_id: 'a1' }))
    expect(screen.getByRole('status').textContent).toBe('')
    // The same words again are news only if the region was emptied between.
    act(() => useApprovalStore.getState().requested(approval('a2', 'git push origin main')))
    expect(screen.getByRole('status').textContent).toBe('Needs you: Allow shell command? git push origin main')
  })

  it('cuts a very long command short', () => {
    render(<RunStatusAnnouncer />)
    act(() => useApprovalStore.getState().requested(approval('a1', `echo ${'x'.repeat(3000)}`)))
    expect(screen.getByRole('status').textContent).toMatch(/^Needs you: Allow shell command\? echo x{195}…$/)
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
