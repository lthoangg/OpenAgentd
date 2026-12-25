/**
 * File → Open Recent and the Dock menu: which workspaces the page reports to
 * the desktop shell, when, and what a choice opens.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { CodingWorkspaceTreeRepository, CodingWorkspaceTreeResponse } from '@/api/types'

const navigate = mock(async (..._args: unknown[]) => {})
mock.module('@tanstack/react-router', () => ({ useRouter: () => ({ navigate }) }))
let send: ((event: { payload: unknown }) => void) | null = null
mock.module('@tauri-apps/api/event', () => ({
  listen: async (event: string, cb: (event: { payload: unknown }) => void) => {
    if (event === 'desktop-command') send = cb
    return () => {}
  },
}))
const invoke = mock(async (..._args: unknown[]) => {})
mock.module('@tauri-apps/api/core', () => ({ invoke }))

import { useDesktopCommands } from '@/lib/desktop-commands'
import { queryClient } from '@/lib/query-client'
import { recentWorkspaces } from '@/lib/recent-workspaces'
import { queryKeys } from '@/queries/keys'
import { useToastStore } from '@/stores/useToastStore'

const repo = (path: string, last_activity_at: string | null, missing = false): CodingWorkspaceTreeRepository =>
  ({ path, name: path, worktrees: [], last_activity_at, missing })
const treeOf = (...repositories: CodingWorkspaceTreeRepository[]): CodingWorkspaceTreeResponse =>
  ({ repositories, chat: { path: '/home/me', name: 'Chat' } }) as CodingWorkspaceTreeResponse

let tree: CodingWorkspaceTreeResponse
let nextId = 1000
const realFetch = globalThis.fetch
const reports = () => invoke.mock.calls.filter((call) => call[0] === 'set_recent_workspaces').map((call) => (call[1] as { workspaces: { path: string }[] }).workspaces.map((w) => w.path))
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

function Harness() {
  useDesktopCommands()
  return null
}

beforeEach(() => {
  window.__TAURI_INTERNALS__ = {}
  send = null
  navigate.mockClear()
  invoke.mockClear()
  useToastStore.setState({ toasts: [] })
  tree = treeOf(repo('/work/old', '2026-01-01T00:00:00Z'), repo('/work/new', '2026-02-01T00:00:00Z'))
  globalThis.fetch = (async () => Response.json(tree)) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  queryClient.removeQueries({ queryKey: queryKeys.coding.tree() })
  globalThis.fetch = realFetch
  delete window.__TAURI_INTERNALS__
})

describe('recentWorkspaces', () => {
  it('lists the last used first, without Chat or folders that are gone', () => {
    const list = recentWorkspaces(treeOf(
      repo('/work/never', null),
      repo('/work/old', '2026-01-01T00:00:00Z'),
      repo('/home/me', '2026-03-01T00:00:00Z'),
      repo('/work/gone', '2026-03-01T00:00:00Z', true),
      repo('/work/new', '2026-02-01T00:00:00Z'),
    ))
    expect(list).toEqual([
      { name: 'new', path: '/work/new' },
      { name: 'old', path: '/work/old' },
      { name: 'never', path: '/work/never' },
    ])
  })

  it('stops at eight', () => {
    expect(recentWorkspaces(treeOf(...Array.from({ length: 12 }, (_, n) => repo(`/w/${n}`, null))))).toHaveLength(8)
  })
})

describe('the desktop shell\'s list', () => {
  it('is reported once loaded, when it changes, and when the window takes focus', async () => {
    render(<Harness />)
    await waitFor(() => expect(reports()).toEqual([['/work/new', '/work/old']]))

    act(() => { queryClient.setQueryData(queryKeys.coding.tree(), { ...tree, groups: [] }) })
    await settle()
    expect(reports()).toHaveLength(1)

    act(() => { queryClient.setQueryData(queryKeys.coding.tree(), treeOf(repo('/work/old', null))) })
    await waitFor(() => expect(reports().at(-1)).toEqual(['/work/old']))

    const before = reports().length
    act(() => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(reports()).toHaveLength(before + 1))
  })

  it('is not reported in a browser', async () => {
    delete window.__TAURI_INTERNALS__
    render(<Harness />)
    await settle()
    expect(reports()).toEqual([])
  })
})

describe('a choice from the menu', () => {
  async function choose(path: string) {
    render(<Harness />)
    await waitFor(() => expect(send).not.toBeNull())
    act(() => { send?.({ payload: { command: `open_recent:${path}`, id: nextId++ } }) })
  }

  it('starts a new session in that workspace', async () => {
    await choose('/work/old')
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/', search: { workspace: '/work/old' }, replace: false }))
  })

  it('says so when the folder has gone since', async () => {
    // The page last heard of it seconds ago, when it was there.
    queryClient.setQueryData(queryKeys.coding.tree(), tree)
    tree = treeOf(repo('/work/old', null, true))
    await choose('/work/old')
    await waitFor(() => expect(useToastStore.getState().toasts[0]?.title).toBe("Couldn't open old"))
    expect(navigate).not.toHaveBeenCalled()
  })

  it('still opens it when the server cannot list its workspaces', async () => {
    queryClient.setQueryData(queryKeys.coding.tree(), tree)
    globalThis.fetch = (async () => new Response(null, { status: 500 })) as unknown as typeof fetch
    await choose('/work/old')
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
  })
})
