import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { WorktreeInfo } from '@/api/types'

mock.module('@tanstack/react-router', () => ({ useNavigate: () => () => {} }))

interface Gate { resolve: () => void; reject: (error: Error) => void }
const gates = new Map<string, Gate>()
const realClient = await import('@/api/client')
mock.module('@/api/client', () => ({
  ...realClient,
  listWorktrees: async () => [],
  removeWorktree: (_source: string, directory: string, options?: { dryRun?: boolean }) => {
    if (options?.dryRun) return Promise.resolve({})
    return new Promise<void>((resolve, reject) => { gates.set(directory, { resolve, reject }) })
  },
}))
const { useWorktreeActions } = await import('@/components/Sidebar/useWorktreeActions')
const { isRemoving } = await import('@/components/Sidebar/worktree-removal-state')

afterEach(() => {
  cleanup()
  gates.clear()
})

const wt = (directory: string): WorktreeInfo => ({ name: directory.split('/').pop()!, directory, branch: 'b', managed: true }) as WorktreeInfo
const A = wt('/wt/a')
const B = wt('/wt/b')

function setup() {
  const errors: Array<string | null> = []
  const removed: string[] = []
  const queryClient = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  const view = renderHook(
    ({ listed }: { listed: string[] }) => useWorktreeActions({
      worktreeSourceByDirectory: new Map(listed.map((dir) => [dir, '/repo'])),
      refreshWorkspaceTree: async () => {},
      setError: (error) => { errors.push(error) },
      onRemoved: (directory) => { removed.push(directory) },
    }),
    { wrapper, initialProps: { listed: ['/wt/a', '/wt/b'] } },
  )
  const remove = async (item: WorktreeInfo) => {
    await act(async () => { view.result.current.setRemoveWorktreeTarget(item) })
    await act(async () => { view.result.current.confirmRemoveWorktree() })
  }
  return { view, errors, removed, remove }
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

describe('useWorktreeActions removals', () => {
  it('keeps two removals at once apart: one finishing leaves the other spinning', async () => {
    const { view, remove, removed } = setup()
    await remove(A)
    await remove(B)
    await settle()
    expect(isRemoving(view.result.current.worktreeRemovals, '/wt/a')).toBe(true)
    expect(isRemoving(view.result.current.worktreeRemovals, '/wt/b')).toBe(true)

    await act(async () => { gates.get('/wt/a')!.resolve() })
    await settle()

    expect(isRemoving(view.result.current.worktreeRemovals, '/wt/a')).toBe(false)
    expect(isRemoving(view.result.current.worktreeRemovals, '/wt/b')).toBe(true)
    expect([...view.result.current.removedWorktreePaths]).toEqual(['/wt/a'])
    expect(removed).toEqual(['/wt/a'])
  })

  it('a failed removal clears itself and hides nothing', async () => {
    const { view, remove, errors } = setup()
    await remove(A)
    await settle()

    await act(async () => { gates.get('/wt/a')!.reject(new Error('worktree is dirty')) })
    await settle()

    expect(view.result.current.worktreeRemovals).toEqual({})
    expect(view.result.current.removedWorktreePaths.size).toBe(0)
    expect(errors.at(-1)).toBe('worktree is dirty')
  })

  it('stops hiding a path that reappears in the tree after it was seen gone', async () => {
    const { view, remove } = setup()
    await remove(A)
    await settle()
    await act(async () => { gates.get('/wt/a')!.resolve() })
    await settle()
    // A tree fetched before the removal still lists it: hidden.
    expect(view.result.current.removedWorktreePaths.has('/wt/a')).toBe(true)

    view.rerender({ listed: ['/wt/b'] })
    expect(view.result.current.removedWorktreePaths.has('/wt/a')).toBe(true)
    // The same path comes back (a worktree made again): shown, nothing left to hide.
    view.rerender({ listed: ['/wt/a', '/wt/b'] })
    expect(view.result.current.removedWorktreePaths.size).toBe(0)
  })
})
