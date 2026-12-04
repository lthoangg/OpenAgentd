import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { FormEvent, ReactNode } from 'react'
import type { WorktreeInfo } from '@/api/types'

mock.module('@tanstack/react-router', () => ({ useNavigate: () => () => {} }))

interface Gate<T> { resolve: (value: T) => void; reject: (error: Error) => void }
const gate = <T,>() => {
  let g!: Gate<T>
  const promise = new Promise<T>((resolve, reject) => { g = { resolve, reject } })
  return { promise, ...g }
}

const creates: Array<ReturnType<typeof gate<unknown>>> = []
const renames = new Map<string, ReturnType<typeof gate<unknown>>>()
const previews = new Map<string, ReturnType<typeof gate<unknown>>>()
const realClient = await import('@/api/client')
mock.module('@/api/client', () => ({
  ...realClient,
  listWorktrees: async () => [],
  resolveSession: () => {
    const g = gate<unknown>()
    creates.push(g)
    return g.promise
  },
  renameWorktree: (directory: string) => {
    const g = gate<unknown>()
    renames.set(directory, g)
    return g.promise
  },
  removeWorktree: (_source: string, directory: string, options?: { dryRun?: boolean }) => {
    if (!options?.dryRun) return Promise.resolve()
    const g = gate<unknown>()
    previews.set(directory, g)
    return g.promise
  },
}))
const { useWorktreeActions } = await import('@/components/Sidebar/useWorktreeActions')

afterEach(() => {
  cleanup()
  creates.length = 0
  renames.clear()
  previews.clear()
})

const wt = (directory: string): WorktreeInfo => ({ name: directory.split('/').pop()!, directory, branch: 'b', managed: true }) as WorktreeInfo
const A = wt('/wt/a')
const B = wt('/wt/b')
const session = { id: 's1', workspace: '/wt/new', created: true }
const submitEvent = { preventDefault() {} } as FormEvent

function setup() {
  const errors: Array<string | null> = []
  const queryClient = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  const view = renderHook(
    () => useWorktreeActions({
      worktreeSourceByDirectory: new Map([['/wt/a', '/repo'], ['/wt/b', '/repo']]),
      refreshWorkspaceTree: async () => {},
      setError: (error) => { errors.push(error) },
      onRemoved: () => {},
    }),
    { wrapper },
  )
  return { view, errors, now: () => view.result.current }
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

describe('useWorktreeActions create dialog', () => {
  it('saves, and closes when the session is made', async () => {
    const { now } = setup()
    act(() => { now().openWorktreeDialog('/repo') })
    act(() => { now().setWorktreeName('task') })
    expect(now().worktreeTarget).toBe('/repo')
    await act(async () => { void now().submitWorktree(submitEvent) })
    expect(now().worktreeLoading).toBe(true)
    expect(now().worktreeName).toBe('task')

    await act(async () => { creates[0]!.resolve(session) })
    await settle()
    expect(now().worktreeTarget).toBeNull()
    expect(now().worktreeLoading).toBe(false)
  })

  it('a failed create gives the form back as typed, with the error on the sidebar line', async () => {
    const { now, errors } = setup()
    act(() => { now().openWorktreeDialog('/repo') })
    act(() => { now().setWorktreeName('task') })
    await act(async () => { void now().submitWorktree(submitEvent) })
    await act(async () => { creates[0]!.reject(new Error('branch exists')) })
    await settle()
    expect(now().worktreeTarget).toBe('/repo')
    expect(now().worktreeLoading).toBe(false)
    expect(now().worktreeName).toBe('task')
    expect(errors.at(-1)).toBe('branch exists')
  })

  it('a reply after the dialog closed, and opened again, changes nothing', async () => {
    const { now } = setup()
    act(() => { now().openWorktreeDialog('/repo') })
    await act(async () => { void now().submitWorktree(submitEvent) })
    act(() => { now().closeWorktreeDialog() })
    // Reopened for the same repository: a fresh form, not saving.
    act(() => { now().openWorktreeDialog('/repo') })
    expect(now().worktreeLoading).toBe(false)

    await act(async () => { creates[0]!.resolve(session) })
    await settle()
    // The first request's reply closed nothing and left the form alone.
    expect(now().worktreeTarget).toBe('/repo')
    expect(now().worktreeLoading).toBe(false)

    // A second submit is its own request; the first one failing late does not stop it.
    await act(async () => { void now().submitWorktree(submitEvent) })
    expect(now().worktreeLoading).toBe(true)
    await act(async () => { creates[0]!.reject(new Error('late')) })
    await settle()
    expect(now().worktreeLoading).toBe(true)
    await act(async () => { creates[1]!.resolve(session) })
    await settle()
    expect(now().worktreeTarget).toBeNull()
  })

  it('a reply after the dialog closed does not open it or touch another dialog', async () => {
    const { now } = setup()
    act(() => { now().openWorktreeDialog('/repo') })
    await act(async () => { void now().submitWorktree(submitEvent) })
    act(() => { now().closeWorktreeDialog() })
    act(() => { now().handleWorktreeEdit(A) })

    await act(async () => { creates[0]!.reject(new Error('late')) })
    await settle()
    expect(now().worktreeTarget).toBeNull()
    expect(now().worktreeEditTarget).toBe(A)
  })
})

describe('useWorktreeActions rename dialog', () => {
  it('saves, and closes when the rename is done', async () => {
    const { now } = setup()
    act(() => { now().handleWorktreeEdit(A) })
    expect(now().worktreeEditTitle).toBe('a')
    act(() => { now().setWorktreeEditTitle('Review') })
    await act(async () => { void now().submitWorktreeTitle(submitEvent) })
    expect(now().worktreeEditLoading).toBe(true)
    await act(async () => { renames.get('/wt/a')!.resolve({}) })
    await settle()
    expect(now().worktreeEditTarget).toBeNull()
    expect(now().worktreeEditLoading).toBe(false)
  })

  it('a reply for a worktree whose dialog was replaced changes nothing', async () => {
    const { now, errors } = setup()
    act(() => { now().handleWorktreeEdit(A) })
    act(() => { now().setWorktreeEditTitle('Review') })
    await act(async () => { void now().submitWorktreeTitle(submitEvent) })
    act(() => { now().closeWorktreeDialog() })
    act(() => { now().handleWorktreeEdit(B) })
    act(() => { now().setWorktreeEditTitle('Other') })

    await act(async () => { renames.get('/wt/a')!.resolve({}) })
    await settle()
    expect(now().worktreeEditTarget).toBe(B)
    expect(now().worktreeEditTitle).toBe('Other')
    expect(now().worktreeEditLoading).toBe(false)
    expect(errors.at(-1)).toBeNull()
  })
})

describe('useWorktreeActions remove confirmation', () => {
  it('shows the branch line once the dry run answers; the dialog stands before that', async () => {
    const { now } = setup()
    act(() => { now().setRemoveWorktreeTarget(A) })
    expect(now().removeWorktreeTarget).toBe(A)
    expect(now().removeWorktreePreview).toBeNull()
    await settle()
    await act(async () => { previews.get('/wt/a')!.resolve({ branch: 'b', action: 'kept' }) })
    expect(now().removeWorktreePreview).toEqual({ branch: 'b', action: 'kept' })
  })

  it('a dry run answered after the confirmation closed or moved to another worktree changes nothing', async () => {
    const { now } = setup()
    act(() => { now().setRemoveWorktreeTarget(A) })
    await settle()
    act(() => { now().setRemoveWorktreeTarget(B) })
    await settle()
    await act(async () => { previews.get('/wt/a')!.resolve({ branch: 'a', action: 'kept' }) })
    expect(now().removeWorktreeTarget).toBe(B)
    expect(now().removeWorktreePreview).toBeNull()

    act(() => { now().setRemoveWorktreeTarget(null) })
    await act(async () => { previews.get('/wt/b')!.resolve({ branch: 'b', action: 'kept' }) })
    expect(now().removeWorktreeTarget).toBeNull()
    expect(now().removeWorktreePreview).toBeNull()
  })

  it('a failed dry run leaves the dialog standing without the branch line', async () => {
    const { now } = setup()
    act(() => { now().setRemoveWorktreeTarget(A) })
    await settle()
    await act(async () => { previews.get('/wt/a')!.reject(new Error('offline')) })
    expect(now().removeWorktreeTarget).toBe(A)
    expect(now().removeWorktreePreview).toBeNull()
  })
})
