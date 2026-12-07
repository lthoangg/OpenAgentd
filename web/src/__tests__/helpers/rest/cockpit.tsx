/**
 * The modules the cockpit layout (`routes/cockpit`) reaches that its route
 * tests do not exercise, stubbed alike for every such test. Call
 * `mockCockpitSurroundings()` at top level, after the test's own router and
 * chat-view mocks, then import `AppLayout`.
 */
import { mock } from 'bun:test'
import { render } from '@testing-library/react'
import type { ComponentType } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { noRetryClient } from './query'

export async function mockCockpitSurroundings(): Promise<void> {
  const realClient = await import('@/api/client')
  mock.module('@/api/client', () => ({
    ...realClient,
    // The session the first message created is not fetched yet.
    getSession: () => new Promise(() => {}),
    validateWorkspace: async () => ({}),
  }))
  mock.module('@/lib/broadcast-sync', () => ({ initBroadcastSync: () => () => {}, broadcastMessage: () => {} }))
  mock.module('@/lib/window-title', () => ({ syncDesktopWindowTitle: () => {} }))
  mock.module('@/hooks/use-needs-you-badge', () => ({ useNeedsYouBadge: () => 0, useNeedsYouCount: () => 0 }))
  const realChatWorkspace = await import('@/queries/useChatWorkspace')
  mock.module('@/queries/useChatWorkspace', () => ({ ...realChatWorkspace, useChatWorkspace: () => null }))
  mock.module('@/lib/fresh-window', () => ({ isFreshDesktopWindow: () => false, clearFreshDesktopWindow: () => {} }))

  // A small agent store: the fields the layout reads, with zustand's
  // selector, getState, setState and subscribe.
  mock.module('@/stores/useAgentStore', () => {
    type State = Record<string, unknown> & { sessionId: string | null }
    const listeners = new Set<(next: State, prev: State) => void>()
    const state: State = {
      sessionId: null,
      sessionTitle: null,
      sessionModel: null,
      sessionThinkingLevel: null,
      cacheInvalidations: [],
      _workspace: null,
      newSession: () => {},
      beginResolvedSession: () => {},
      _drainCacheInvalidations: () => [],
    }
    return {
      useAgentStore: Object.assign(
        (selector: (s: State) => unknown) => selector(state),
        {
          getState: () => state,
          setState: (partial: Partial<State> | ((draft: State) => void)) => {
            const prev = { ...state }
            if (typeof partial === 'function') partial(state)
            else Object.assign(state, partial)
            for (const listener of listeners) listener(state, prev)
          },
          subscribe: (listener: (next: State, prev: State) => void) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
        },
      ),
    }
  })
}

/** Render `AppLayout` in a fresh no-retry query client; `rerender` keeps that client. */
export function renderLayout(AppLayout: ComponentType) {
  const client = noRetryClient()
  const tree = () => (
    <QueryClientProvider client={client}>
      <AppLayout />
    </QueryClientProvider>
  )
  const view = render(tree())
  return { rerender: () => view.rerender(tree()) }
}
