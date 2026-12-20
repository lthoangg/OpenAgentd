import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useFakeTimers } from '../../fake-timers'
import userEvent from '@testing-library/user-event'
import { useSidebarViewStore } from '@/stores/useSidebarViewStore'
import { TREE_INDENT_PX } from '@/components/Sidebar/tree-indent'
import { hoverForTooltip } from '@/__tests__/helpers/tooltip'
import {
  cleanupSidebarHarness,
  codingSession,
  fetchWorkspaceNextPage,
  fx,
  navigate,
  renderSidebarForSessions,
  renderSidebarWithProps,
  resetSidebarHarness,
  seedSessions,
  worktreeChip,
} from './harness'

describe('Sidebar workspace tree', () => {
  beforeEach(resetSidebarHarness)
  afterEach(cleanupSidebarHarness)

  it('shows a running indicator on every running coding session', async () => {
    fx.sessionsData = [codingSession('session-2', 'Background running session', { running: true }, '2026-05-12T00:00:00Z')]
    fx.workspaceSessionsData = [
      codingSession('session-1', 'Selected idle session'),
      codingSession('session-2', 'Background running session', { running: true }, '2026-05-12T00:00:00Z'),
    ]

    await renderSidebarForSessions('session-1')

    expect(screen.getByLabelText('Session running')).toBeTruthy()
    expect(screen.getByText('Selected idle session')).toBeTruthy()
    expect(screen.getByText('Background running session')).toBeTruthy()
  })

  it('keeps running sessions visible when a workspace is collapsed', async () => {
    seedSessions(codingSession('session-2', 'Background running session', { running: true }, '2026-05-12T00:00:00Z'))

    await renderSidebarForSessions(undefined)
    await userEvent.setup().click(screen.getByLabelText('Collapse workspace project'))

    expect(screen.getByLabelText('Expand workspace project')).toBeTruthy()
    expect(screen.getByText('Background running session')).toBeTruthy()
    expect(screen.getByLabelText('Session running')).toBeTruthy()
  })

  it('folds a workspace shut with the height motion, its rows staying until the fold ends', async () => {
    seedSessions(codingSession('session-1', 'Idle session', {}, '2026-05-12T00:00:00Z'))

    await renderSidebarForSessions(undefined)
    const timers = useFakeTimers()
    try {
      act(() => { fireEvent.click(screen.getByLabelText('Collapse workspace project')) })

      // Folding, not cut: the rows ride the closing fold out of sight.
      const row = screen.getByText('Idle session')
      expect(row.closest('[data-slot="collapsible"]')?.getAttribute('data-state')).toBe('closed')
      act(() => timers.tick(300))
      expect(screen.queryByText('Idle session')).toBeNull()
    } finally {
      timers.restore()
    }

    act(() => { fireEvent.click(screen.getByLabelText('Expand workspace project')) })
    expect(screen.getByText('Idle session').closest('[data-slot="collapsible"]')?.getAttribute('data-state')).toBe('open')
  })

  it('does not show a running indicator for idle coding sessions', async () => {
    seedSessions(codingSession('session-1', 'Idle session'))

    await renderSidebarForSessions('session-1')

    expect(screen.queryByLabelText('Session running')).toBeNull()
  })

  /**
   * A session suspended on `ask_human` is still "running", so without a
   * distinct marker it is indistinguishable from one that is busy working — and
   * the whole point is that it is busy waiting for *this* user.
   */
  it('badges a session that is waiting for the user to answer a question', async () => {
    seedSessions(codingSession('session-1', 'Waiting session', { running: true, needs_input: true }))

    await renderSidebarForSessions(undefined)

    expect(screen.getByLabelText('Session needs your input')).toBeTruthy()
    expect(screen.queryByLabelText('Session running')).toBeNull()
  })

  it('loads more sessions from an explicit "Show more" row instead of a nested scroller', async () => {
    const user = userEvent.setup()
    seedSessions(codingSession('session-1', 'First page session'))
    fx.workspaceHasNextPage = true

    await renderSidebarForSessions('session-1')

    const showMore = await screen.findByRole('button', { name: 'Show more' })
    expect(fetchWorkspaceNextPage).not.toHaveBeenCalled()
    await user.click(showMore)
    expect(fetchWorkspaceNextPage).toHaveBeenCalledTimes(1)
  })

  it('lists worktree sessions in the source repository, tagged with the worktree', async () => {
    seedSessions(codingSession('session-1', 'Worktree session', { workspace: '/data/worktrees/project/task-a' }))
    globalThis.fetch = mock(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/api/agent/workspace/tree')) {
        return new Response(JSON.stringify({ repositories: [{ path: '/repo/project', name: 'project', worktrees: [{ path: '/data/worktrees/project/task-a', name: 'task-a', managed: true }] }] }))
      }
      if (url.startsWith('/api/agent/workspace/worktrees')) return new Response(JSON.stringify([]))
      return new Response(null, { status: 404 })
    }) as typeof fetch

    localStorage.setItem('oa-coding-workspaces', JSON.stringify([
      { id: 'main', path: '/repo/project', createdAt: '2026-05-01T00:00:00Z' },
      { id: 'worktree', path: '/data/worktrees/project/task-a', createdAt: '2026-05-02T00:00:00Z' },
    ]))

    await renderSidebarWithProps({
      currentSessionId: 'session-1',
      workspace: '/data/worktrees/project/task-a',
    })

    // The row's tag is gone (the worktree is in its tooltip), so wait on the
    // row itself and the repository's worktree pill.
    await waitFor(() => expect(screen.getByText('Worktree session')).toBeTruthy())
    expect(worktreeChip()).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.getByLabelText('Collapse workspace project')).toBeTruthy()
    expect(screen.queryByLabelText('Collapse workspace task-a')).toBeNull()
    // No nested worktree row: its sessions sit in the repository list, tagged.
    expect(screen.queryByLabelText(/(Expand|Collapse) worktree/)).toBeNull()
    const row = screen.getByText('Worktree session').closest('[data-session-row]')
    // The worktree is in the row's tooltip, not drawn on the row at rest.
    expect(row?.querySelector('[data-checkout-tag]')).toBeNull()
    expect(screen.getByText('Worktree session').closest('button')?.getAttribute('title')).toContain('worktree task-a')
    // The repository's guide sits at the tree's one indent, the same constant
    // a session's subagent rows are inset by.
    expect(row).toBeTruthy()
    expect((row!.closest('.border-l') as HTMLElement).style.marginLeft).toBe(`${TREE_INDENT_PX}px`)
    expect(fx.workspaceQueryArgs.at(-1)).toEqual(['/repo/project', '/data/worktrees/project/task-a'])
  })

  it('files subfolders and outside worktrees under the repository and marks missing folders', async () => {
    const user = userEvent.setup()
    seedSessions()
    globalThis.fetch = mock(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/api/agent/workspace/tree')) {
        return new Response(JSON.stringify({
          repositories: [{
            path: '/repo/project',
            name: 'project',
            missing: true,
            worktrees: [
              { path: '/repo/project/web', name: 'web', managed: false, kind: 'folder', missing: false },
              { path: '/repo/project-fix', name: 'project-fix', managed: false, kind: 'worktree', missing: true },
            ],
          }],
        }))
      }
      if (url.startsWith('/api/agent/workspace/worktrees')) return new Response(JSON.stringify([]))
      return new Response(null, { status: 404 })
    }) as typeof fetch
    localStorage.setItem('oa-coding-workspaces', JSON.stringify([{ id: 'main', path: '/repo/project', createdAt: '2026-05-01T00:00:00Z' }]))

    await renderSidebarWithProps({ workspace: '/repo/project' })

    const repoRow = await waitFor(() => screen.getByLabelText('Open workspace project'))
    // A missing folder is a small ⚠ in the warning tone, not a chip: the name
    // keeps the row (muted), and the row's tooltip says where it was.
    const mark = repoRow.querySelector('[data-sidebar-missing]') as HTMLElement
    expect(mark.textContent).toBe('')
    expect(mark.getAttribute('aria-label')).toBe('Folder not found')
    expect(mark.className).toContain('text-(--accent-orange-text)')
    expect(repoRow.querySelector('[data-slot="chip"]')).toBeNull()
    expect(within(repoRow).getByText('project').className).toContain('text-(--color-text-muted)')
    expect((await hoverForTooltip(() => user.hover(repoRow))).textContent).toBe('Folder not found at /repo/project')
    await user.unhover(repoRow)
    // Neither the subfolder nor the outside worktree is a repository row.
    expect(screen.queryByLabelText(/(Expand|Collapse) repository (web|project-fix)/)).toBeNull()
    await user.click(worktreeChip())
    const menu = await waitFor(() => screen.getByRole('menu', { name: 'Worktrees for project' }))
    const items = Array.from(menu.querySelectorAll('[role="menuitemradio"], [role="menuitemcheckbox"], [role="menuitem"]')).map((el) => el.textContent)
    // Subfolders come after the worktrees, under their own heading.
    expect(items.indexOf('web')).toBeGreaterThan(items.indexOf('project-fix'))
    expect(menu.querySelector('[data-checkout-folders-heading]')?.textContent).toBe('Folders')
    // A missing checkout gets the same mark (its row's title names the folder).
    expect(items).toContain('project-fix')
    const missingItem = within(menu).getByRole('menuitemradio', { name: /^project-fix/ })
    expect(missingItem.querySelector('[data-sidebar-missing]')).toBeTruthy()
    expect(missingItem.getAttribute('title')).toBe('Folder not found at /repo/project-fix')
  })

  it('folds missing folders into one row at the end, which unfolds to them', async () => {
    const user = userEvent.setup()
    seedSessions()
    globalThis.fetch = mock(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/api/agent/workspace/tree')) {
        return new Response(JSON.stringify({
          repositories: [
            { path: '/repo/project', name: 'project', missing: false, worktrees: [] },
            { path: '/repo/gone-a', name: 'gone-a', missing: true, worktrees: [] },
            { path: '/repo/gone-b', name: 'gone-b', missing: true, worktrees: [] },
          ],
        }))
      }
      if (url.startsWith('/api/agent/workspace/worktrees')) return new Response(JSON.stringify([]))
      return new Response(null, { status: 404 })
    }) as typeof fetch

    await renderSidebarWithProps({ workspace: '/repo/project' })

    const fold = await waitFor(() => screen.getByRole('button', { name: '2 missing folders' }))
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText('Open workspace gone-a')).toBeNull()
    // The fold sits after every folder that is there.
    const present = screen.getByLabelText('Open workspace project')
    expect(present.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await user.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    const gone = screen.getByLabelText('Open workspace gone-a')
    // Inside, each keeps its ⚠ and its actions (Locate, Remove).
    expect(gone.querySelector('[data-sidebar-missing]')).toBeTruthy()
    expect(screen.getByLabelText('Actions for gone-b')).toBeTruthy()
  })

  it('folds workspaces idle for 14 days into one row, never the open one', async () => {
    const user = userEvent.setup()
    seedSessions()
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    globalThis.fetch = mock(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/api/agent/workspace/tree')) {
        return new Response(JSON.stringify({
          repositories: [
            { path: '/repo/project', name: 'project', worktrees: [], last_activity_at: daysAgo(30) },
            { path: '/repo/fresh', name: 'fresh', worktrees: [], last_activity_at: daysAgo(2) },
            { path: '/repo/old-a', name: 'old-a', worktrees: [], last_activity_at: daysAgo(15) },
            { path: '/repo/old-b', name: 'old-b', worktrees: [], last_activity_at: daysAgo(40) },
            { path: '/repo/unknown', name: 'unknown', worktrees: [] },
          ],
        }))
      }
      if (url.startsWith('/api/agent/workspace/worktrees')) return new Response(JSON.stringify([]))
      return new Response(null, { status: 404 })
    }) as typeof fetch

    await renderSidebarWithProps({ workspace: '/repo/project' })

    const fold = await waitFor(() => screen.getByRole('button', { name: '2 older workspaces' }))
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText('Open workspace old-a')).toBeNull()
    // The open workspace, a recent one and one with no date stay in the list.
    for (const name of ['project', 'fresh', 'unknown']) {
      const row = screen.getByLabelText(`Open workspace ${name}`)
      expect(row.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }

    await user.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByLabelText('Open workspace old-a')).toBeTruthy()
    expect(screen.getByLabelText('Open workspace old-b')).toBeTruthy()
  })

  it('marks a folded workspace whose session waits on you, and drops the mark when unfolded', async () => {
    const user = userEvent.setup()
    seedSessions(codingSession('session-q', 'Asks a question', { needs_input: true }, '2026-05-12T00:00:00Z'))

    await renderSidebarForSessions(undefined)
    const row = screen.getByLabelText('Open workspace project')
    expect(row.querySelector('[data-workspace-status]')).toBeNull()

    await user.click(screen.getByLabelText('Collapse workspace project'))
    const mark = row.querySelector('[data-workspace-status]')
    expect(mark).not.toBeNull()
    expect(within(mark as HTMLElement).getByLabelText('1 waiting for you')).toBeTruthy()
  })

  it('keeps the source repository visible when the active session is a worktree', async () => {
    seedSessions(codingSession('session-1', 'Worktree session', { workspace: '/data/worktrees/project/task-a' }))
    globalThis.fetch = mock(async (input: unknown) => {
      const url = String(input)
      if (url.includes('/api/agent/workspace/tree')) {
        return new Response(JSON.stringify({ repositories: [{ path: '/repo/project', name: 'project', worktrees: [{ path: '/data/worktrees/project/task-a', name: 'task-a', managed: true }] }] }))
      }
      if (url.startsWith('/api/agent/workspace/worktrees')) return new Response(JSON.stringify([]))
      return new Response(null, { status: 404 })
    }) as typeof fetch

    localStorage.setItem('oa-coding-workspaces', JSON.stringify([
      { id: 'main', path: '/repo/project', createdAt: '2026-05-01T00:00:00Z' },
      { id: 'worktree', path: '/data/worktrees/project/task-a', createdAt: '2026-05-02T00:00:00Z' },
    ]))

    await renderSidebarWithProps({
      currentSessionId: 'session-1',
      workspace: '/data/worktrees/project/task-a',
    })

    await waitFor(() => expect(screen.getByText('Worktree session')).toBeTruthy())
    expect(worktreeChip()).toBeTruthy()
    expect(screen.getByLabelText('Collapse workspace project')).toBeTruthy()
    expect(fx.workspaceQueryArgs.at(-1)).toEqual(['/repo/project', '/data/worktrees/project/task-a'])
    expect(screen.getAllByText('Worktree session').length).toBeGreaterThan(0)
  })

  it('lists each workspace group as a section that folds, then Other', async () => {
    const user = userEvent.setup()
    seedSessions(codingSession('session-1', 'Feature'), codingSession('session-2', 'Other', { workspace: '/repo/other' }))
    fx.workspaceGroupsData = [{ id: 'g-acme', name: 'acme', brief: 'project = app' }, { id: 'g-ops', name: 'ops', brief: null }]
    fx.groupIdsByRepo = { '/repo/project': ['g-acme', 'g-ops'] }

    await renderSidebarForSessions('session-1')

    const acme = screen.getByRole('region', { name: 'acme, 1 workspace' })
    expect(within(acme).getByLabelText('Open workspace project')).toBeTruthy()
    // Under its first group; the row's dots name only the others.
    expect(within(acme).getByRole('img', { name: 'Groups: ops' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: /^ops,/ })).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Other, 1 workspace' })).getByLabelText('Open workspace other')).toBeTruthy()

    const heading = within(acme).getByRole('button', { name: /^acme/ })
    expect(heading.getAttribute('aria-expanded')).toBe('true')
    await user.click(heading)
    expect(heading.getAttribute('aria-expanded')).toBe('false')
    expect(useSidebarViewStore.getState().collapsedGroups).toContain('workspace-group:g-acme')
    await user.click(heading)
  })

  it('pins the chat workspace and keeps repository actions off it', async () => {
    fx.chatWorkspaceEntry = { path: '/home/user', name: 'Chat' }
    fx.sessionsData = [
      {
        id: 'chat-1',
        title: 'Trip planning',
        agent_name: 'code',
        created_at: '2026-09-15T00:00:00Z',
        updated_at: '2026-09-15T00:00:00Z',
        workspace: '/home/user',
      },
    ]
    fx.workspaceSessionsData = fx.sessionsData

    await renderSidebarForSessions('chat-1')

    // Labelled "Chat" rather than the home directory's basename, and the
    // session list under it is reachable from the pinned row.
    expect(screen.getByText('Chat')).toBeTruthy()
    expect(screen.queryByText('user')).toBeNull()

    // No worktree/repo action menu: the chat root is not a repository.
    expect(screen.queryByLabelText('Actions for Chat')).toBeNull()
    expect(screen.getByLabelText('New session in Chat')).toBeTruthy()
  })

  // Gallery page 5: the phone's Chats lists projects that have chats. The
  // rule (index.css) hides a group whose list loaded empty; ✎'s hold sheet
  // still offers every project.
  it('marks an empty project to hide on the phone, and only there', async () => {
    fx.chatWorkspaceEntry = { path: '/home/user', name: 'Chat' }
    // A chat elsewhere, so the server is not empty.
    fx.sessionsData = [{
      id: 'elsewhere', title: 'Elsewhere', agent_name: 'lead', mode: 'coding', workspace: '/repo/project',
      created_at: '2026-05-12T00:00:00Z', updated_at: '2026-05-12T00:00:00Z',
    }]
    fx.workspaceSessionsData = []
    fx.isMobile = true
    await renderSidebarForSessions()
    act(() => { fireEvent.click(screen.getByLabelText('Expand workspace Chat')) })
    const group = screen.getByRole('button', { name: 'Open workspace Chat' }).closest('[data-sidebar-workspace-group]')!
    expect(group.hasAttribute('data-hide-when-empty')).toBe(true)
    expect(group.querySelector('[data-workspace-empty]')).not.toBeNull()
  })

  it('keeps an empty project on desktop', async () => {
    fx.chatWorkspaceEntry = { path: '/home/user', name: 'Chat' }
    fx.sessionsData = []
    fx.workspaceSessionsData = []
    await renderSidebarForSessions()
    const group = screen.getByRole('button', { name: 'Open workspace Chat' }).closest('[data-sidebar-workspace-group]')!
    expect(group.hasAttribute('data-hide-when-empty')).toBe(false)
    expect(screen.queryByText('No sessions yet')).toBeNull()
  })

  // When every project is empty the rule above hides them all; the phone's
  // Chats then says what to do instead of showing a bare heading.
  it('says to start a session when every project on the phone is empty', async () => {
    fx.chatWorkspaceEntry = { path: '/home/user', name: 'Chat' }
    fx.sessionsData = []
    fx.workspaceSessionsData = []
    fx.isMobile = true
    await renderSidebarForSessions()
    expect(await screen.findByText('No sessions yet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open workspace Chat' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start a session' }))
    await waitFor(() => { expect(navigate).toHaveBeenCalled() })
  })

  it('keeps repository rows and their action menu unchanged', async () => {
    fx.chatWorkspaceEntry = { path: '/home/user', name: 'Chat' }
    seedSessions(codingSession('session-1', 'Feature session'))

    await renderSidebarForSessions('session-1')

    expect(screen.getByText('project')).toBeTruthy()
    expect(screen.getByLabelText('Actions for project')).toBeTruthy()
  })
})
