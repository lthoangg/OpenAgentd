import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { WorkspaceRelocateResponse } from '@/api/types'

interface Gate<T> { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void }
const gate = <T,>(): Gate<T> => {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

interface Listing { path: string; parent: string | null; directories: Array<{ name: string; path: string }> }
const browses: Array<{ path: string | null | undefined; gate: Gate<Listing> }> = []
const checks: Array<{ to: string; dryRun: boolean; gate: Gate<WorkspaceRelocateResponse> }> = []
const realClient = await import('@/api/client')
mock.module('@/api/client', () => ({
  ...realClient,
  browseWorkspaces: (path?: string | null) => {
    const g = gate<Listing>()
    browses.push({ path, gate: g })
    return g.promise
  },
  relocateCodingWorkspace: (_from: string, to: string, dryRun?: boolean) => {
    const g = gate<WorkspaceRelocateResponse>()
    checks.push({ to, dryRun: dryRun === true, gate: g })
    return g.promise
  },
}))
const { RelocateWorkspaceDialog } = await import('@/components/relocate/RelocateWorkspaceDialog')

afterEach(() => {
  cleanup()
  browses.length = 0
  checks.length = 0
})

const preview = (to: string): WorkspaceRelocateResponse => ({
  from: '/code/old', workspace: to, dry_run: true, sessions: 2, scheduled_tasks: 0, worktrees: [], groups: [], merge: false, target_sessions: 0, moved_worktrees: [], warnings: [],
})
const listing = (path: string, dirs: string[] = []): Listing => ({
  path, parent: '/code', directories: dirs.map((name) => ({ name, path: `${path}/${name}` })),
})
const flush = () => act(async () => { await Promise.resolve() })

describe('RelocateWorkspaceDialog', () => {
  it('drops a folder check that answers after the dialog was closed and opened again', async () => {
    const pickFolder = async () => '/code/new'
    const props = { name: 'old', pickFolder, onClose: () => {}, onRelocated: () => {} }
    const view = render(<RelocateWorkspaceDialog from="/code/old" {...props} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose folder…' })) })
    await flush()
    expect(checks).toHaveLength(1)

    view.rerender(<RelocateWorkspaceDialog from={null} {...props} />)
    view.rerender(<RelocateWorkspaceDialog from="/code/old" {...props} />)
    await act(async () => { checks[0].gate.resolve(preview('/code/new')) })

    expect(screen.getByText('Locate "old"')).toBeTruthy()
    expect(screen.queryByText('Move "old" to this folder?')).toBeNull()
  })

  it('shows the folder clicked last when an earlier listing answers after it', async () => {
    render(<RelocateWorkspaceDialog from="/code/old" name="old" onClose={() => {}} onRelocated={() => {}} />)
    await act(async () => { browses[0].gate.resolve(listing('/code', ['a', 'b'])) })

    fireEvent.click(screen.getByRole('button', { name: 'a' }))
    fireEvent.click(screen.getByRole('button', { name: 'b' }))
    expect(browses.map((b) => b.path)).toEqual(['/code', '/code/a', '/code/b'])
    await act(async () => { browses[2].gate.resolve(listing('/code/b')) })
    await act(async () => { browses[1].gate.resolve(listing('/code/a')) })

    expect(screen.getByTitle('/code/b')).toBeTruthy()
    expect(screen.queryByTitle('/code/a')).toBeNull()
  })

  it('checks the folder on screen, then moves it after the confirm', async () => {
    const relocated: string[] = []
    render(<RelocateWorkspaceDialog from="/code/old" name="old" onClose={() => {}} onRelocated={(r) => relocated.push(r.workspace)} />)
    await act(async () => { browses[0].gate.resolve(listing('/code/new')) })

    fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }))
    expect(checks.map((c) => [c.to, c.dryRun])).toEqual([['/code/new', true]])
    await act(async () => { checks[0].gate.resolve(preview('/code/new')) })
    expect(screen.getByText('2 sessions')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Move workspace' }))
    expect(screen.getByRole('button', { name: 'Back' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { checks[1].gate.resolve({ ...preview('/code/new'), dry_run: false }) })
    expect(relocated).toEqual(['/code/new'])
  })

  it('keeps the confirm open with the reason when the move fails', async () => {
    render(<RelocateWorkspaceDialog from="/code/old" name="old" onClose={() => {}} onRelocated={() => {}} />)
    await act(async () => { browses[0].gate.resolve(listing('/code/new')) })
    fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }))
    await act(async () => { checks[0].gate.resolve(preview('/code/new')) })
    fireEvent.click(screen.getByRole('button', { name: 'Move workspace' }))
    await act(async () => { checks[1].gate.reject(new Error('disk full')) })

    expect(screen.getByText('Move "old" to this folder?')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Back' }).hasAttribute('disabled')).toBe(false)
  })
})
