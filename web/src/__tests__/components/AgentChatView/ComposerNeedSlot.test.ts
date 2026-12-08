/**
 * What stands in the composer's place: a need until "Reply in chat" gives the
 * box back; a plan also gives it back while its comments wait in the box, or
 * once the Plan tab's Reply in chat chose the box for it.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import { useNeedReply } from '@/components/AgentChatView/ComposerNeedSlot'
import { replyToPlanInChat, setPlanCommentsInChat, usePlanCommentsInChat } from '@/components/PlanReview/plan-comments-in-chat'
import type { ComposerNeed } from '@/components/composer/useComposerNeed'

const plan = { kind: 'plan', id: 'q1' } as ComposerNeed
const block = { path: null, revision: 1, comments: [{ quote: 'Model', text: 'Rename it' }] }

afterEach(() => usePlanCommentsInChat.setState({ block: null, repliedReview: null }))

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

  // The bug: with the Plan tab beside the chat, its Reply in chat (no
  // comments) left the composer's one-line card in the box's place, so
  // there was nowhere to type.
  it("gives the box back when the Plan tab's Reply in chat chose it for this plan, and not for the next", () => {
    const { result, rerender } = renderHook(({ need }) => useNeedReply(need), { initialProps: { need: plan } })
    act(() => replyToPlanInChat('q1'))
    expect(result.current.shown).toBeNull()
    const next = { kind: 'plan', id: 'q2' } as ComposerNeed
    rerender({ need: next })
    expect(result.current.shown).toBe(next)
  })

  it('puts the plan back in the box\'s place when a steer is cancelled', () => {
    const { result } = renderHook(() => useNeedReply(plan))
    act(() => replyToPlanInChat('q1'))
    act(() => result.current.showAgain())
    expect(result.current.shown).toBe(plan)
  })
})
