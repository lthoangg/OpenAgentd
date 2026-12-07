/**
 * Step 6.6 (motion review): the plan card took the composer's place with
 * "A plan to review" and one row of buttons, then a frame later swapped to
 * the plan's name and grew a second row as the plan loaded. The plan need
 * waits for the plan instead, so the card arrives whole and only fades.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { renderHook } from '@testing-library/react'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

let planQuery: { isPending: boolean; data?: unknown } = { isPending: true }
mock.module('@/queries/useSessionPlanQuery', () => ({
  useSessionPlanQuery: () => planQuery,
}))

const { useComposerNeed } = await import('@/components/composer/useComposerNeed')
const { useAgentStore } = await import('@/stores/useAgentStore')

beforeEach(() => {
  useAgentStore.setState({ sessionId: 's1', questionCard: questionCardOf(null) })
})
afterEach(() => {
  useAgentStore.setState({ questionCard: questionCardOf(null) })
})

describe('useComposerNeed and a plan to approve', () => {
  it('waits for the plan to load before the plan takes the composer\'s place', () => {
    useAgentStore.setState({
      questionCard: questionCardOf({ id: 'q', sessionId: 's1', toolCallId: 'c', questions: [], kind: 'plan_review' } as never),
    })
    planQuery = { isPending: true }
    const { result, rerender } = renderHook(() => useComposerNeed())
    expect(result.current).toBeNull()

    planQuery = { isPending: false, data: { plan: { content: '# A plan' } } }
    rerender()
    expect(result.current).toEqual({ kind: 'plan', id: 'q' })
  })

  it('shows a question at once, whatever the plan', () => {
    useAgentStore.setState({
      questionCard: questionCardOf({ id: 'q2', sessionId: 's1', toolCallId: 'c', questions: [{ question: 'Which?' }], kind: 'ask' } as never),
    })
    planQuery = { isPending: true }
    const { result } = renderHook(() => useComposerNeed())
    expect(result.current).toEqual({ kind: 'question', id: 'q2' })
  })
})
