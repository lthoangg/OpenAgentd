import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import { forwardRef } from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { HANDOFF_ACTIVE_MS } from '@/components/AgentChatView/useDraftHandoff'
import type { ComposerHandoff } from '@/components/composer/Composer'
import { runOf } from '@/stores/useAgentStore/run-state'
import { agentStoreModule, chatAgentState, mockChatViewModules, resolvingSession } from '@/__tests__/helpers/chatview/chat-view-mocks'

// What AgentChatView last handed its composer.
let latestCapture: ((snapshot: ComposerHandoff) => void) | undefined
let latestEnterFrom: ComposerHandoff | null | undefined
let latestPlacement: string | undefined

mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
mockChatViewModules({
  '@/utils/workspace': () => ({
    saveLastWorkspace: () => {}, removeWorkspace: () => {},
    workspaceLabel: (workspace: string) => workspace,
    pathBasename: (path: string) => path.split('/').pop() ?? path,
    sameWorkspacePath: (a: string, b: string) => a === b,
    getChatWorkspaceEntry: () => null,
    setChatWorkspaceEntry: () => {},
  }),
  '@/components/AgentView': () => ({ AgentView: () => <div data-testid="transcript" /> }),
})
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    unknown,
    { onHandoffCapture?: (snapshot: ComposerHandoff) => void; enterFrom?: ComposerHandoff | null; placement?: string }
  >(function ComposerMock({ onHandoffCapture, enterFrom, placement }, _ref) {
    latestCapture = onHandoffCapture
    latestEnterFrom = enterFrom
    latestPlacement = placement
    return null
  }),
}))

mock.module('@/stores/useAgentStore', () => {
  const state = chatAgentState({ sessionId: null as string | null })
  return agentStoreModule(Object.assign(state, resolvingSession(state)), { subscribe: true })
})

const { useAgentStore } = await import('@/stores/useAgentStore')

// Deterministic timers (Bun has no jest-style fake timer API); see ToastStack.test.tsx.
function useFakeTimers() {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  let now = 0
  let sequence = 0
  const timers = new Map<number, { callback: () => void; due: number }>()
  globalThis.setTimeout = ((callback: TimerHandler, delay?: number) => {
    const id = ++sequence
    timers.set(id, { callback: callback as () => void, due: now + (delay ?? 0) })
    return id as unknown as ReturnType<typeof setTimeout>
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id: number) => { timers.delete(id) }) as typeof clearTimeout
  return {
    tick(ms: number) {
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.due <= now) {
          timers.delete(id)
          timer.callback()
        }
      }
    },
    restore() {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
    },
  }
}

const snapshot: ComposerHandoff = { rect: { left: 280, top: 300, width: 640, height: 96 }, focused: true }
let timers: ReturnType<typeof useFakeTimers> | null = null

afterEach(() => {
  timers?.restore()
  timers = null
  cleanup()
})

beforeEach(() => {
  latestCapture = undefined
  latestEnterFrom = undefined
  latestPlacement = undefined
  useAgentStore.setState({ sessionId: null, sessionRun: runOf(false) })
})

describe('AgentChatView draft → session hand-off', () => {
  it('glides the composer from the centered screen and fades the hero out over the chat', () => {
    const { rerender } = render(<AgentChatView workspace="/repo/handoff" />)
    expect(screen.getByTestId('new-session-screen')).toBeTruthy()
    expect(latestPlacement).toBe('inline')

    // Submit: the inline composer reports where it sat, then the optimistic
    // send ends the draft.
    latestCapture?.(snapshot)
    timers = useFakeTimers()
    useAgentStore.setState({ sessionRun: runOf(true) })
    rerender(<AgentChatView workspace="/repo/handoff" />)

    expect(latestPlacement).toBe('docked')
    expect(latestEnterFrom).toEqual(snapshot)
    expect(screen.getByTestId('transcript')).toBeTruthy()
    expect(screen.getByTestId('new-session-screen-leaving')).toBeTruthy()
    expect(screen.queryByTestId('new-session-screen')).toBeNull()

    act(() => timers!.tick(HANDOFF_ACTIVE_MS))
    expect(screen.queryByTestId('new-session-screen-leaving')).toBeNull()
    expect(latestEnterFrom).toBeNull()
  })

  it('opens another session from the draft without a hand-off', () => {
    const { rerender } = render(<AgentChatView workspace="/repo/handoff" />)
    latestCapture?.(snapshot)
    useAgentStore.setState({ sessionId: 'other' })
    rerender(<AgentChatView sessionId="other" workspace="/repo/handoff" />)

    expect(screen.queryByTestId('new-session-screen-leaving')).toBeNull()
    expect(latestEnterFrom ?? null).toBeNull()
  })
})
