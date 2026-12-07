/**
 * The header's change count reads the Changes tab's query and refreshes it
 * the moment a turn ends, so "3 changed" is right as the agent stops.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { useWorkspaceChangeCount } from '@/components/AgentChatView/useWorkspaceChangeCount'
import { queryKeys } from '@/queries/keys'
import { useAgentStore } from '@/stores/useAgentStore'
import { runOf } from '@/stores/useAgentStore/run-state'

afterEach(() => {
  cleanup()
  useAgentStore.setState({ sessionRun: runOf(false) })
})

const WS = '/w'

function setup(status: object, changes?: object) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } })
  client.setQueryData(queryKeys.coding.status(WS), status)
  if (changes) client.setQueryData(queryKeys.coding.changes(WS), changes)
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return { client, wrapper }
}

describe('useWorkspaceChangeCount', () => {
  it("is the Changes tab's total in a git workspace, and nothing in Chat or outside git", () => {
    const { wrapper } = setup({ is_git_repo: true, branch: 'main' }, { workspace: WS, is_git_repo: true, files: [], total: 4, truncated: false })
    expect(renderHook(() => useWorkspaceChangeCount(WS, false), { wrapper }).result.current).toBe(4)
    expect(renderHook(() => useWorkspaceChangeCount(WS, true), { wrapper }).result.current).toBeNull()
    const plain = setup({ is_git_repo: false, branch: null })
    expect(renderHook(() => useWorkspaceChangeCount(WS, false), { wrapper: plain.wrapper }).result.current).toBeNull()
  })

  it('marks the count stale when a turn ends', () => {
    const { client, wrapper } = setup({ is_git_repo: true, branch: 'main' }, { workspace: WS, is_git_repo: true, files: [], total: 1, truncated: false })
    useAgentStore.setState({ sessionRun: runOf(true) })
    renderHook(() => useWorkspaceChangeCount(WS, false), { wrapper })
    expect(client.getQueryState(queryKeys.coding.changes(WS))?.isInvalidated).toBe(false)
    act(() => useAgentStore.setState({ sessionRun: runOf(false) }))
    expect(client.getQueryState(queryKeys.coding.changes(WS))?.isInvalidated).toBe(true)
  })
})
