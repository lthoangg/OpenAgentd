/**
 * Step 6.6 (motion review): the plan card took the composer's place with
 * "A plan to review" and one row of buttons, then a frame later swapped to
 * the plan's name and grew a second row as the plan loaded. The plan need
 * waits for the plan instead (fetching it when the cache has none), so the
 * card arrives whole and only fades.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

const refetch = mock(async () => {})
let planQuery: { isPending: boolean; data?: unknown; refetch: typeof refetch } = { isPending: true, refetch }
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
  const review = () => useAgentStore.setState({
    questionCard: questionCardOf({ id: 'q', sessionId: 's1', toolCallId: 'c', questions: [], kind: 'plan_review' } as never),
  })

  it('waits for the plan to load before the plan takes the composer\'s place', () => {
    review()
    planQuery = { isPending: true, refetch }
    const { result, rerender } = renderHook(() => useComposerNeed())
    expect(result.current).toBeNull()

    planQuery = { isPending: false, data: { plan: { content: '# A plan' } }, refetch }
    rerender()
    expect(result.current).toEqual({ kind: 'plan', id: 'q' })
  })

  // The review can arrive before the cache learns of the plan (it held "no
  // plan" from when the chat opened): it fetches the plan once and waits.
  it('fetches the plan when the cache has none, then shows the card with it', async () => {
    review()
    refetch.mockClear()
    planQuery = { isPending: false, data: { plan: null }, refetch }
    const { result, rerender } = renderHook(() => useComposerNeed())
    expect(result.current).toBeNull()
    expect(refetch).toHaveBeenCalledTimes(1)

    planQuery = { isPending: false, data: { plan: { content: '# A plan' } }, refetch }
    await act(async () => {})
    rerender()
    expect(result.current).toEqual({ kind: 'plan', id: 'q' })
  })

  it('shows the card anyway when the fetch finds no plan', async () => {
    review()
    planQuery = { isPending: false, data: { plan: null }, refetch }
    const { result } = renderHook(() => useComposerNeed())
    expect(result.current).toBeNull()
    await act(async () => {})
    expect(result.current).toEqual({ kind: 'plan', id: 'q' })
  })

  it('shows a question at once, whatever the plan', () => {
    useAgentStore.setState({
      questionCard: questionCardOf({ id: 'q2', sessionId: 's1', toolCallId: 'c', questions: [{ question: 'Which?' }], kind: 'ask' } as never),
    })
    planQuery = { isPending: true, refetch }
    const { result } = renderHook(() => useComposerNeed())
    expect(result.current).toEqual({ kind: 'question', id: 'q2' })
  })
})
