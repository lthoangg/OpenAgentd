/**
 * A plan waiting for approval, above the chat composer: one line that names
 * it and opens it. The decision lives with the plan (the Plan tab), so the
 * strip has no Approve and its keys answer nothing; the composer stays a
 * composer. It steps aside while the Plan tab is on screen.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

const answer = mock((..._args: unknown[]) => {})
mock.module('@/components/AskUser/useQuestionResolver', () => ({
  useQuestionResolver: () => ({ submitting: false, error: null, answer }),
}))
mock.module('@/queries/useSessionPlanQuery', () => ({
  useSessionPlanQuery: () => ({ data: { plan: { content: '# Add coupon codes\n\n1. Model', updated_at: '', done_when: 'A code takes its discount off.' } } }),
}))

const { PlanWaitingStrip } = await import('@/components/PlanReview/PlanWaitingStrip')
const { useAgentStore } = await import('@/stores/useAgentStore')
const { _resetKeyboardForTests } = await import('@/lib/keyboard/dispatcher')
const { APP_EVENTS } = await import('@/lib/app-events')
const { resetPlanSurface, usePlanSurface } = await import('@/components/PlanReview/plan-surface')
const { getPlatform } = await import('@/hooks/use-platform')
// The platform's own modifier: ⌘ on macOS, Ctrl elsewhere.
const mod = ['macos', 'ios'].includes(getPlatform().os) ? { metaKey: true } : { ctrlKey: true }

beforeEach(() => {
  answer.mockClear()
  resetPlanSurface()
  useAgentStore.setState({
    sessionId: 's1',
    questionCard: questionCardOf({ id: 'q', sessionId: 's1', toolCallId: 'c', questions: [], kind: 'plan_review', planRevision: 2 } as never),
  })
})
afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
  useAgentStore.setState({ questionCard: questionCardOf(null) })
})

describe('PlanWaitingStrip', () => {
  it('names the plan in the shared words and offers only Open plan', () => {
    render(<PlanWaitingStrip />)
    expect(screen.getByText('Needs you · plan rev 2')).toBeTruthy()
    expect(screen.getByText('Add coupon codes')).toBeTruthy()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open plan'])
    for (const answerName of [/^Approve/, 'Reply in chat']) {
      expect(screen.queryByRole('button', { name: answerName })).toBeNull()
    }
  })

  it('opens the plan', () => {
    const opened = mock(() => {})
    window.addEventListener(APP_EVENTS.openPlan, opened)
    try {
      render(<PlanWaitingStrip />)
      fireEvent.click(screen.getByRole('button', { name: 'Open plan' }))
      expect(opened).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(APP_EVENTS.openPlan, opened)
    }
  })

  it('answers nothing with ⌘↵ or ⌘⇧↵: the keys belong to the plan', () => {
    render(<PlanWaitingStrip />)
    fireEvent.keyDown(window, { key: 'Enter', ...mod })
    fireEvent.keyDown(window, { key: 'Enter', ...mod, shiftKey: true })
    expect(answer).not.toHaveBeenCalled()
  })

  it('counts as a link to the plan while mounted, so the transcript row drops its own', () => {
    const { unmount } = render(<PlanWaitingStrip />)
    expect(usePlanSurface.getState().links).toBe(1)
    unmount()
    expect(usePlanSurface.getState().links).toBe(0)
  })

  it('steps aside while the Plan tab is on screen', () => {
    usePlanSurface.setState({ tabShown: true })
    const { container } = render(<PlanWaitingStrip />)
    expect(container.textContent).toBe('')
  })

  it('is gone without an open plan review', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null) })
    const { container } = render(<PlanWaitingStrip />)
    expect(container.textContent).toBe('')
  })
})
