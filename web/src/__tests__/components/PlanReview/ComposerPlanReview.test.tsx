/**
 * A plan to approve, in the composer's place: Reply in chat, Approve, and
 * Approve and keep going with the real turn count. ⌘↵ approves, ⌘⇧↵
 * approves and starts the goal.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

const answer = mock((..._args: unknown[]) => {})
mock.module('@/components/AskUser/useQuestionResolver', () => ({
  useQuestionResolver: () => ({ submitting: false, error: null, answer, answerSecret: () => {} }),
}))
mock.module('@/queries/useSessionPlanQuery', () => ({
  useSessionPlanQuery: () => ({ data: { plan: { content: '# Add coupon codes\n\n1. Model', updated_at: '', done_when: 'A code takes its discount off.' } } }),
}))
mock.module('@/queries/useGoalSettingsQuery', () => ({
  useGoalSettingsQuery: () => ({ data: { max_turns: 4, keep_going_default: false } }),
}))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
}))
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => false }))

const { ComposerPlanReview } = await import('@/components/PlanReview/ComposerPlanReview')
const { useAgentStore } = await import('@/stores/useAgentStore')
const { resetPlanDecisionChoice } = await import('@/components/PlanReview/usePlanDecision')
const { _resetKeyboardForTests } = await import('@/lib/keyboard/dispatcher')
const { clearPlanReviewDrafts, writePlanReviewDraft } = await import('@/components/PlanReview/plan-comments')

beforeEach(() => {
  answer.mockClear()
  resetPlanDecisionChoice()
  useAgentStore.setState({
    sessionId: 's1',
    questionCard: questionCardOf({ id: 'q', sessionId: 's1', toolCallId: 'c', questions: [], kind: 'plan_review', planRevision: 2 } as never),
  })
})
afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
  clearPlanReviewDrafts()
  useAgentStore.setState({ questionCard: questionCardOf(null) })
})

describe('ComposerPlanReview', () => {
  it('names the plan and offers the three answers, with the real turn count', () => {
    render(<ComposerPlanReview onReply={() => {}} />)
    expect(screen.getByText('Add coupon codes')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reply in chat' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve and keep going (4 turns)' })).toBeTruthy()
    expect(screen.getByText('⌘↵ approves · ⌘⇧↵ keeps going')).toBeTruthy()
  })

  it('approves with ⌘↵', () => {
    render(<ComposerPlanReview onReply={() => {}} />)
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(answer).toHaveBeenCalledWith([['Approve']])
  })

  it('approves and starts the goal with ⌘⇧↵', () => {
    render(<ComposerPlanReview onReply={() => {}} />)
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true, shiftKey: true })
    expect(answer).toHaveBeenCalledWith([['Approve']], { keepGoing: {} })
  })

  it('gives the box back with Reply in chat', () => {
    const onReply = mock(() => {})
    render(<ComposerPlanReview onReply={onReply} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reply in chat' }))
    expect(onReply).toHaveBeenCalledTimes(1)
    expect(answer).not.toHaveBeenCalled()
  })

  it('waits while comments on the plan are not sent yet', () => {
    writePlanReviewDraft('q', { comments: [{ id: 'c1', quote: 'Model', text: 'Rename it' }], overall: '' })
    render(<ComposerPlanReview onReply={() => {}} />)
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Approve and keep going (4 turns)' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Send or remove your plan comments first')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(answer).not.toHaveBeenCalled()
  })

  it('is gone without an open plan review', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null) })
    const { container } = render(<ComposerPlanReview onReply={() => {}} />)
    expect(container.textContent).toBe('')
  })
})
