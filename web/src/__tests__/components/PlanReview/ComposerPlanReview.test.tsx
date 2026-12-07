/**
 * A plan to approve, in the composer's place: Open plan, Reply in chat,
 * Approve, and Approve and keep going with the real turn count. ⌘↵
 * approves, ⌘⇧↵ approves and starts the goal. While the Plan tab is on
 * screen it answers instead, and this is one line with no buttons.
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
const { resetPlanSurface, usePlanSurface } = await import('@/components/PlanReview/plan-surface')

beforeEach(() => {
  answer.mockClear()
  resetPlanDecisionChoice()
  resetPlanSurface()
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
  it('names the plan in the shared words and offers Open plan and the three answers, with the real turn count', () => {
    render(<ComposerPlanReview onReply={() => {}} />)
    expect(screen.getByText('Add coupon codes')).toBeTruthy()
    expect(screen.getByText('Needs you · plan rev 2')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open plan' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'View plan' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Reply in chat' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve and keep going (4 turns)' })).toBeTruthy()
    expect(screen.getByText('⌘↵ approves · ⌘⇧↵ keeps going')).toBeTruthy()
  })

  it('counts as a card on screen while mounted, so the transcript row drops its link', () => {
    const { unmount } = render(<ComposerPlanReview onReply={() => {}} />)
    expect(usePlanSurface.getState().cards).toBe(1)
    unmount()
    expect(usePlanSurface.getState().cards).toBe(0)
  })

  it('shrinks to one line with no buttons while the Plan tab answers, and the keys still answer', () => {
    usePlanSurface.setState({ tabShown: true })
    render(<ComposerPlanReview onReply={() => {}} />)
    expect(screen.getByText('Needs you · plan rev 2 · open in the canvas · ⌘↵ Approve · ⌘⇧↵ Keep going')).toBeTruthy()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.getByRole('group', { name: 'Needs you · plan rev 2' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true, shiftKey: true })
    expect(answer).toHaveBeenCalledWith([['Approve']], { keepGoing: {} })
  })

  it('changes the turns from the keep-going button\'s own menu, so the count shows once', async () => {
    render(<ComposerPlanReview onReply={() => {}} />)
    expect(screen.queryByLabelText('Turns for this goal')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Change turns' }))
    const turns = await screen.findByLabelText('Turns for this goal')
    fireEvent.change(turns, { target: { value: '9' } })
    expect(screen.getByRole('button', { name: 'Approve and keep going (9 turns)' })).toBeTruthy()
    // What keeping going means is said in the menu, not in a hint over the buttons.
    expect(screen.getByRole('button', { name: 'Approve and keep going (9 turns)' }).getAttribute('title')).toBeNull()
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
