/**
 * What stands in the composer's place: a question or a stopped run, until
 * "Reply in chat" gives the box back. A plan never does: its decision is in
 * the Plan tab, and the composer keeps a strip that opens it.
 */
import { describe, expect, it } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import { useNeedReply } from '@/components/AgentChatView/ComposerNeedSlot'
import type { ComposerNeed } from '@/components/composer/useComposerNeed'

const question = { kind: 'question', id: 'q1' } as ComposerNeed

describe('useNeedReply', () => {
  it('shows the need until Reply in chat, and the next need again', () => {
    const { result, rerender } = renderHook(({ need }) => useNeedReply(need), { initialProps: { need: question } })
    expect(result.current.shown).toBe(question)
    act(() => result.current.reply())
    expect(result.current.shown).toBeNull()
    const next = { kind: 'question', id: 'q2' } as ComposerNeed
    rerender({ need: next })
    expect(result.current.shown).toBe(next)
  })

  it('puts the need back in the box\'s place when a steer is cancelled', () => {
    const { result } = renderHook(() => useNeedReply(question))
    act(() => result.current.reply())
    act(() => result.current.showAgain())
    expect(result.current.shown).toBe(question)
  })

  it('never puts a plan in the box\'s place', () => {
    const { result } = renderHook(() => useNeedReply({ kind: 'plan', id: 'p1' } as ComposerNeed))
    expect(result.current.shown).toBeNull()
  })
})
