/**
 * What stands in the composer's place: a need until "Reply in chat" gives the
 * box back; a plan also gives it back while its comments wait in the box.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import { useNeedReply } from '@/components/AgentChatView/ComposerNeedSlot'
import { setPlanCommentsInChat } from '@/components/PlanReview/plan-comments-in-chat'
import type { ComposerNeed } from '@/components/composer/useComposerNeed'

const plan = { kind: 'plan', id: 'q1' } as ComposerNeed
const block = { path: null, revision: 1, comments: [{ quote: 'Model', text: 'Rename it' }] }

afterEach(() => setPlanCommentsInChat(null))

describe('useNeedReply', () => {
  it('shows the need until Reply in chat, and the next need again', () => {
    const { result, rerender } = renderHook(({ need }) => useNeedReply(need), { initialProps: { need: plan } })
    expect(result.current.shown).toBe(plan)
    act(() => result.current.reply())
    expect(result.current.shown).toBeNull()
    const next = { kind: 'plan', id: 'q2' } as ComposerNeed
    rerender({ need: next })
    expect(result.current.shown).toBe(next)
  })

  it('gives the box back while the plan comments wait in it', () => {
    const { result } = renderHook(() => useNeedReply(plan))
    expect(result.current.shown).toBe(plan)
    act(() => setPlanCommentsInChat(block as never))
    expect(result.current.shown).toBeNull()
    act(() => setPlanCommentsInChat(null))
    expect(result.current.shown).toBe(plan)
  })
})
