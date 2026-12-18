import { afterEach, describe, expect, it } from 'bun:test'
import { fakeTimeouts } from '../../helpers/fake-timers'
import { act, cleanup, renderHook } from '@testing-library/react'
import { HANDOFF_ACTIVE_MS, useDraftHandoff } from '@/components/AgentChatView/useDraftHandoff'
import type { ComposerHandoff } from '@/components/composer/Composer'

const snapshot: ComposerHandoff = { rect: { left: 10, top: 300, width: 640, height: 96 }, focused: true }

type Props = { isDraft: boolean; sessionId?: string; reducedMotion: boolean }

function renderHandoff(initial: Props) {
  return renderHook((props: Props) => useDraftHandoff(props), { initialProps: initial })
}

let timers: ReturnType<typeof fakeTimeouts> | null = null
afterEach(() => {
  cleanup()
  timers?.restore()
  timers = null
})

describe('useDraftHandoff', () => {
  it('hands the captured snapshot over when the first message ends the draft, then settles', () => {
    timers = fakeTimeouts({ now: 1_000_000 })
    const { result, rerender } = renderHandoff({ isDraft: true, reducedMotion: false })
    expect(result.current.active).toBe(false)

    result.current.capture(snapshot)
    rerender({ isDraft: false, reducedMotion: false })
    expect(result.current.active).toBe(true)
    expect(result.current.snapshot).toEqual(snapshot)

    act(() => timers!.tick(HANDOFF_ACTIVE_MS))
    expect(result.current.active).toBe(false)
    expect(result.current.snapshot).toBeNull()
  })

  it('is not a hand-off when the draft is left by opening a session', () => {
    const { result, rerender } = renderHandoff({ isDraft: true, reducedMotion: false })
    result.current.capture(snapshot)
    rerender({ isDraft: false, sessionId: 'other', reducedMotion: false })
    expect(result.current.active).toBe(false)
  })

  it('stays instant with reduced motion', () => {
    const { result, rerender } = renderHandoff({ isDraft: true, reducedMotion: true })
    result.current.capture(snapshot)
    rerender({ isDraft: false, reducedMotion: true })
    expect(result.current.active).toBe(false)
  })

  it('cross-fades without a glide when the snapshot is stale', () => {
    timers = fakeTimeouts({ now: 1_000_000 })
    const { result, rerender } = renderHandoff({ isDraft: true, reducedMotion: false })
    // e.g. a `/btw` sent from the draft, which does not leave it.
    result.current.capture(snapshot)
    act(() => timers!.tick(6_000))
    rerender({ isDraft: false, reducedMotion: false })
    expect(result.current.active).toBe(true)
    expect(result.current.snapshot).toBeNull()
  })

  it('ends the hand-off when a new draft opens before it settles', () => {
    timers = fakeTimeouts({ now: 1_000_000 })
    const { result, rerender } = renderHandoff({ isDraft: true, reducedMotion: false })
    result.current.capture(snapshot)
    rerender({ isDraft: false, reducedMotion: false })
    expect(result.current.active).toBe(true)

    rerender({ isDraft: true, reducedMotion: false })
    expect(result.current.active).toBe(false)
    expect(result.current.snapshot).toBeNull()
  })
})
