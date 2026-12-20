/**
 * What stands in the composer's place: a question or a stopped run, until
 * "Reply in chat" gives the box back. A plan never does: its decision is in
 * the Plan tab, and the composer keeps a strip that opens it.
 */
import { beforeEach, describe, expect, it } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import { useNeedReply } from '@/components/AgentChatView/ComposerNeedSlot'
import type { ComposerNeed } from '@/components/composer/useComposerNeed'

const question = { kind: 'question', id: 'q1' } as ComposerNeed

describe('useNeedReply', () => {
  beforeEach(() => {
    const { result, unmount } = renderHook(() => useNeedReply(null))
    act(() => result.current.showAgain())
    unmount()
  })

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

  it('shares the reply, so the transcript knows the box is back', () => {
    const composer = renderHook(() => useNeedReply(question))
    const transcript = renderHook(() => useNeedReply(question))
    act(() => composer.result.current.reply())
    expect(transcript.result.current.shown).toBeNull()
  })
})
