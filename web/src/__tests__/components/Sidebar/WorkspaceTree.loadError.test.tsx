import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanupSidebarHarness, resetSidebarHarness } from './harness'

describe('WorkspaceTree load error', () => {
  beforeEach(resetSidebarHarness)
  afterEach(cleanupSidebarHarness)

  it('keeps the error with Retry busy while a read after the failure runs, instead of a blank list', async () => {
    let failTree = true
    let gate: Promise<void> | null = null
    let release: () => void = () => {}
    const baseFetch = globalThis.fetch
    globalThis.fetch = mock(async (input: unknown, init?: unknown) => {
      if (String(input).includes('/api/agent/workspace/tree')) {
        if (gate) await gate
        if (failTree) return new Response(JSON.stringify({ detail: 'boom' }), { status: 500 })
        return new Response(JSON.stringify({ repositories: [{ path: '/repo/project', name: 'project', worktrees: [], group_ids: [] }], chat: null, groups: [] }))
      }
      return baseFetch(input as RequestInfo, init as RequestInit | undefined)
    }) as typeof fetch
    const { Sidebar } = await import('@/components/Sidebar')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <Sidebar workspace={null} />
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: 'Retry' })

    // Something else starts a read (another window changed the workspaces)
    // while the server still fails: the error stays, Retry shows it is busy.
    gate = new Promise<void>((resolve) => { release = resolve })
    act(() => { window.dispatchEvent(new Event('workspaces-changed')) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' }).hasAttribute('disabled')).toBe(true))
    expect(screen.getByRole('alert').textContent).toBe("Couldn't load workspaces.")
    expect(screen.queryByRole('status', { name: 'Loading workspaces' })).toBeNull()
    expect(screen.queryByText('No workspaces yet')).toBeNull()

    await act(async () => { release() })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' }).hasAttribute('disabled')).toBe(false))
    expect(screen.getByRole('alert').textContent).toBe("Couldn't load workspaces.")

    gate = null
    failTree = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'Open workspace project' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
