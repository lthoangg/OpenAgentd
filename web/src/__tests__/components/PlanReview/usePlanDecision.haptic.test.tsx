/**
 * Approving a plan ends in the system's success pattern once the server took
 * the answer (G3), on top of the tap's tick every answer has; a failed answer
 * plays no success.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const haptics: string[] = []
mock.module('@/lib/haptics', () => ({
  softHapticFeedback: () => haptics.push('soft'),
  mediumHapticFeedback: () => haptics.push('medium'),
  selectionHapticFeedback: () => haptics.push('selection'),
  outcomeHapticFeedback: (outcome: string) => haptics.push(`outcome:${outcome}`),
  alignmentHapticFeedback: () => {},
  haptic: () => haptics.push('haptic'),
}))

const { usePlanDecision, resetPlanDecisionChoice } = await import('@/components/PlanReview/usePlanDecision')
const { useAgentStore } = await import('@/stores/useAgentStore')

const REAL_FETCH = globalThis.fetch
const review = { id: 'plan:s1', sessionId: 's1', revision: 2, submitted: true, agentWorking: false }
let answerStatus = 200
let approvals = 0

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  haptics.length = 0
  answerStatus = 200
  approvals = 0
  resetPlanDecisionChoice()
  useAgentStore.setState({ sessionId: 's1', markTurnResuming: () => {} })
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/plan/approve')) {
      approvals += 1
      return answerStatus === 200
        ? new Response(JSON.stringify({ status: 'accepted', message_id: 'm' }), { status: 202 })
        : new Response(JSON.stringify({ detail: 'boom' }), { status: answerStatus })
    }
    return new Response(JSON.stringify({ max_turns: 50, keep_going_default: true }))
  }) as unknown as typeof fetch
})
afterEach(() => {
  cleanup()
  globalThis.fetch = REAL_FETCH
})

describe('usePlanDecision — haptic', () => {
  it('plays success once the approval went', async () => {
    const { result } = renderHook(() => usePlanDecision({ review, doneWhen: 'It ships.' }), { wrapper })
    await act(async () => { result.current.approveAs(false) })
    await waitFor(() => expect(haptics).toEqual(['soft', 'outcome:success']))
  })

  it('plays no success when the approval failed', async () => {
    answerStatus = 500
    const { result } = renderHook(() => usePlanDecision({ review, doneWhen: 'It ships.' }), { wrapper })
    await act(async () => { result.current.approveAs(true) })
    await waitFor(() => expect(result.current.error).not.toBeNull())
    expect(haptics).toEqual(['soft'])
  })

  it('a second tap in the same frame sends no second approval', async () => {
    const { result } = renderHook(() => usePlanDecision({ review, doneWhen: 'It ships.' }), { wrapper })
    // Both taps read the same render, as two taps before React re-renders do.
    const decision = result.current
    await act(async () => {
      decision.approveAs(false)
      decision.approveAs(false)
    })
    await waitFor(() => expect(haptics).toContain('outcome:success'))
    expect(approvals).toBe(1)
    expect(result.current.error).toBeNull()
  })
})
