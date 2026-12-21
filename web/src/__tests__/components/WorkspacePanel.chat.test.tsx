/**
 * Chat workspaces in WorkspacePanel.
 *
 * The chat root is the user's home directory and usually not a git repo, so
 * the dock must not present a Git review tab (or spend git probes on it) while
 * keeping file tabs and terminals available.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { linuxBrowserPlatform } from '@/__tests__/helpers/comp-nz/module-stubs'
import { renderWithQueryAct } from '@/__tests__/helpers/comp-nz/render'
import { iconStubs } from '@/__tests__/helpers/comp-nz/icons'
import type React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const WORKSPACE = '/home/user'
const filesResponse = { workspace: WORKSPACE, truncated: true, files: [] }

mock.module('lucide-react', iconStubs)
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
mock.module('@/hooks/use-platform', linuxBrowserPlatform)

let requestedUrls: string[] = []
/** What the workspace tree says of WORKSPACE: a Git repository, or a plain folder. */
let workspaceIsGit = true
/** The session's goal and side questions, as the server holds them. */
let goal: Record<string, unknown> | null = null
let sideQuestionTotal = 0

beforeEach(() => {
  requestedUrls = []
  workspaceIsGit = true
  goal = null
  sideQuestionTotal = 0
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    requestedUrls.push(url)
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify(filesResponse))
    if (url.includes('/workspace/tree')) {
      return new Response(JSON.stringify({ repositories: [{ path: WORKSPACE, name: 'user', worktrees: [], git: workspaceIsGit }], chat: null, groups: [] }))
    }
    if (url.includes('/goal')) return new Response(JSON.stringify({ goal }))
    if (url.includes('/btw/count')) return new Response(JSON.stringify({ total: sideQuestionTotal }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})

afterEach(cleanup)

async function renderPanel(chatWorkspace: boolean, { openGit = false, sessionId = null as string | null } = {}) {
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  await renderWithQueryAct(
    <WorkspacePanel
      workspace={WORKSPACE}
      open
      sessionId={sessionId}
      chatWorkspace={chatWorkspace}
      viewRequest={openGit ? { view: 'review', key: 1 } : null}
    />
  )
  // The tree, the goal and the side-question count land after the first paint.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
}

/** The "+" menu's rows by name, opening it first: an empty canvas points there. */
async function menuRowNames(): Promise<string[]> {
  if (!screen.queryByRole('menu', { name: 'Open in canvas' })) {
    await act(async () => { screen.getByRole('button', { name: 'Open in canvas' }).click() })
  }
  const menu = screen.getByRole('menu', { name: 'Open in canvas' })
  return within(menu).getAllByRole('menuitem').map((item) => item.getAttribute('aria-label') ?? '')
}
const menuRow = async (name: string) => {
  await menuRowNames()
  return within(screen.getByRole('menu', { name: 'Open in canvas' })).queryByRole('menuitem', { name })
}

describe('WorkspacePanel chat workspace', () => {
  it('never offers Git or probes git for a session root, even when asked to open it', async () => {
    await renderPanel(true, { openGit: true })

    expect(screen.queryByRole('button', { name: 'Changes' })).toBeNull()
    expect(await menuRowNames()).not.toContain('Changes')
    expect(await menuRowNames()).toContain('Terminal')
    expect(
      requestedUrls.filter(
        (url) =>
          url.includes('git-diff') ||
          url.includes('/workspace/status') ||
          url.includes('git/history'),
      ),
    ).toEqual([])
  })

  it('starts a coding workspace empty, with Changes in the "+" menu', async () => {
    await renderPanel(false)

    expect(screen.queryByRole('button', { name: 'Changes' })).toBeNull()
    expect(screen.getByText('No tab open')).toBeTruthy()
    const changes = await menuRow('Changes')
    await act(async () => { changes!.click() })
    const gitTab = screen.getByRole('button', { name: 'Changes' })
    expect(gitTab.getAttribute('aria-current')).toBe('true')
    expect(screen.queryByText('No tab open')).toBeNull()

    // Changes is an ordinary tab: closing it empties the canvas again.
    await act(async () => { screen.getByRole('button', { name: 'Close Changes' }).click() })
    expect(screen.queryByRole('button', { name: 'Changes' })).toBeNull()
    expect(screen.getByText('No tab open')).toBeTruthy()
  })

  it('offers Git again when the open dock moves from Session to a project', async () => {
    // The dock stays open across workspace switches, so the same panel
    // instance receives the new workspace.
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const panel = (workspace: string, chatWorkspace: boolean) => (
      <QueryClientProvider client={queryClient}>
        <WorkspacePanel workspace={workspace} open chatWorkspace={chatWorkspace} />
      </QueryClientProvider>
    )
    let rerender: (ui: React.ReactElement) => void = () => {}
    await act(async () => {
      rerender = render(panel(WORKSPACE, true)).rerender
    })
    expect(await menuRowNames()).not.toContain('Changes')

    await act(async () => {
      rerender(panel('/home/user/code/site', false))
    })
    expect(await menuRowNames()).toContain('Changes')
  })
})

/** Where you are decides: a folder without Git gets no Git view, as Session does. */
describe('WorkspacePanel in a folder without Git', () => {
  it('offers no Changes row and leads with what it can show: files, preview, terminal', async () => {
    workspaceIsGit = false
    await renderPanel(false)

    expect(await menuRowNames()).toEqual(['Find file…', 'Preview', 'Terminal', 'Automations', 'Usage'])
  })

  it('does not open the Git view when asked to, and probes no git', async () => {
    workspaceIsGit = false
    await renderPanel(false, { openGit: true })

    expect(screen.queryByRole('button', { name: 'Changes' })).toBeNull()
    expect(screen.queryByText(/Not a git repository/i)).toBeNull()
    expect(requestedUrls.filter((url) => url.includes('git-diff') || url.includes('git/history'))).toEqual([])
  })

  it('keeps Changes first in a repository', async () => {
    await renderPanel(false)
    expect(await menuRowNames()).toEqual(['Changes', 'History', 'Terminal', 'Preview', 'Find file…', 'Automations', 'Usage'])
  })
})

/** Empty things take no room: Result and Side questions show once the session has one. */
describe('WorkspacePanel "+" rows for things a session may not have', () => {
  it('lists neither Result nor Side questions for a session without them', async () => {
    await renderPanel(false, { sessionId: 's1' })
    const names = await menuRowNames()
    expect(names).not.toContain('Result')
    expect(names).not.toContain('Side questions')
    expect(names).toContain('Automations')
  })

  it('lists Result once the session has a goal, and Side questions once it has one', async () => {
    goal = { id: 'g1', session_id: 's1', objective: 'Ship it', status: 'active', pause_reason: null, detail: null, max_turns: 50, turns_used: 1, tokens_used: 10, active_seconds: 5, rejected_claims: 0, created_at: '2026-11-14T00:00:00Z', updated_at: '2026-11-14T00:00:00Z', ended_at: null }
    sideQuestionTotal = 2
    await renderPanel(false, { sessionId: 's1' })
    const names = await menuRowNames()
    expect(names).toContain('Result')
    expect(names).toContain('Side questions')
  })
})
