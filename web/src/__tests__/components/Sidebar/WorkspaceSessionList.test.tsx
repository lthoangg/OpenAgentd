import { describe, it, expect, mock, afterEach } from 'bun:test'
import type { ComponentProps } from 'react'
import { act, screen, cleanup, fireEvent } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { WorkspaceSessionList } from '@/components/Sidebar/WorkspaceSessionList'
import type { SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { useFakeTimers } from '../../fake-timers'
import { renderWithQuery, testQueryClient } from '../../helpers/settings/query'

const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

const noop = () => {}

/** The list for `/test/workspace` with every handler a no-op unless given. */
function renderList(props: Partial<ComponentProps<typeof WorkspaceSessionList>> = {}, client: QueryClient = testQueryClient()) {
  return renderWithQuery(
    <WorkspaceSessionList
      path="/test/workspace"
      onSessionSelect={noop}
      onSessionDelete={noop}
      onSessionEdit={noop}
      onSessionLongPress={noop}
      onSessionContextActions={noop}
      {...props}
    />,
    client,
  )
}

/** Seeds the first page of a workspace's session list. */
function seedPage(client: QueryClient, data: SessionResponse[], page: { path?: string; has_more?: boolean; next_cursor?: string | null; remaining?: number } = {}) {
  const { path = '/test/workspace', has_more = false, next_cursor = null, ...extra } = page
  client.setQueryData(queryKeys.session.sessions.workspace(path, 'activity'), {
    pages: [{ data, has_more, next_cursor, ...extra }],
    pageParams: [null],
  })
}

/** A top-level session in `/test/workspace`. */
const session = (id: string, title: string, extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id,
  title,
  workspace: '/test/workspace',
  interaction_mode: 'code',
  created_at: new Date().toISOString(),
  updated_at: null,
  agent_name: 'code',
  ...extra,
})

describe('WorkspaceSessionList — first load', () => {
  // An empty list while loading, then every row at once, made the sidebar
  // jump as it filled. Placeholder rows hold the space instead.
  it('holds placeholder rows while the sessions load', () => {
    // Never resolves: the list stays loading.
    globalThis.fetch = mock(() => new Promise<Response>(() => {})) as unknown as typeof fetch
    renderList({ path: '/loading/workspace' })
    expect(screen.getByRole('status', { name: 'Loading sessions' })).toBeTruthy()
    expect(screen.queryByText('No sessions yet')).toBeNull()
  })

  it('says "No sessions yet" as a compact empty state once the list loaded empty', async () => {
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ data: [], has_more: false, next_cursor: null }))) as unknown as typeof fetch
    renderList({ path: '/empty/workspace' })

    // Sentence case, no trailing period, at row scale (no centred 48px chip).
    const title = await screen.findByText('No sessions yet')
    const empty = title.closest('[data-empty-state="compact"]') as HTMLElement
    expect(empty).toBeTruthy()
    expect(empty.className).toContain('px-1.5')
    expect(screen.queryByText('No sessions yet.')).toBeNull()
  })

  it('says how many sessions Show more adds: the next page, or fewer when that is all', () => {
    const row = (id: string): SessionResponse => ({ id, title: id, workspace: '/paged/workspace', agent_name: 'code', created_at: new Date().toISOString(), updated_at: null })
    const show = (remaining: number | undefined) => {
      const client = testQueryClient({ staleTime: Infinity })
      seedPage(client, [row('a'), row('b')], { path: '/paged/workspace', has_more: true, next_cursor: 'c', ...(remaining === undefined ? {} : { remaining }) })
      renderList({ path: '/paged/workspace' }, client)
    }
    show(12)
    expect(screen.getByRole('button', { name: 'Show 5 more' })).toBeTruthy()
    cleanup()
    show(3)
    expect(screen.getByRole('button', { name: 'Show 3 more' })).toBeTruthy()
    cleanup()
    // An older server sends no count.
    show(undefined)
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy()
  })
})

/** A delegated session as the session list carries it (a child row of its sender). */
const childRow = (id: string, parent: string, handle: string, title: string, extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id,
  parent_session_id: parent,
  title,
  workspace: '/test/workspace',
  interaction_mode: 'code',
  created_at: new Date().toISOString(),
  updated_at: null,
  agent_name: handle,
  ...extra,
})
/** The team roster entry for it (`GET /sessions/{id}/team`). */
const member = (id: string, sender: string, handle: string, status = 'answered', extra: Record<string, unknown> = {}) => ({
  id: `link-${id}`,
  sender_session_id: sender,
  session_id: id,
  handle,
  status,
  detail: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  running: false,
  title: null,
  workspace: '/test/workspace',
  workspace_name: 'workspace',
  ...extra,
})

/** A lead with one `explorer#1` subagent, seeded with its roster. */
function seedLeadWithChild(lead: { id: string; title: string }, child: { id: string; title: string }): QueryClient {
  const client = testQueryClient()
  seedPage(client, [session(lead.id, lead.title, { subagents: [childRow(child.id, lead.id, 'explorer#1', child.title)] })])
  client.setQueryData(queryKeys.session.team(lead.id), { team: [member(child.id, lead.id, 'explorer#1')] })
  return client
}

describe('WorkspaceSessionList — subagent sessions', () => {
  it('renders subagent sessions directly indented under parent session and selects them on click', async () => {
    const client = seedLeadWithChild({ id: 'parent-123', title: 'Implement feature X' }, { id: 'sub-456', title: 'Audit authentication routes' })
    const handleSelect = mock(() => {})
    renderList({ currentSessionId: 'parent-123', onSessionSelect: handleSelect }, client)

    // Subagents start collapsed, even under the open session.
    expect(screen.getByText('Implement feature X')).toBeTruthy()
    expect(screen.queryByText('Audit authentication routes')).toBeNull()
    fireEvent.click(screen.getByLabelText('Expand 1 agent'))
    expect(screen.getByText('explorer#1')).toBeTruthy()
    expect(screen.getByText('Audit authentication routes')).toBeTruthy()

    // Click subagent
    fireEvent.click(screen.getByText('explorer#1'))
    expect(handleSelect).toHaveBeenCalledTimes(1)
    const selectedArg = handleSelect.mock.calls[0][0] as SessionResponse
    expect(selectedArg.id).toBe('sub-456')
    expect(selectedArg.parent_session_id).toBe('parent-123')
    expect(selectedArg.title).toBe('Audit authentication routes')
    expect(handleSelect.mock.calls[0][1]).toBe('/test/workspace')
  })

  it('opens a delegated session that runs in another workspace in that workspace, named by its handle from the roster', async () => {
    const client = testQueryClient()
    // The row has no agent name yet: the roster supplies the handle.
    seedPage(client, [session('parent-far', 'Ship the orders API', { subagents: [childRow('far-1', 'parent-far', '', 'Add the queue', { workspace: '/other/infra', agent_name: null })] })])
    client.setQueryData(queryKeys.session.team('parent-far'), {
      team: [member('far-1', 'parent-far', 'code#1', 'working', { workspace: '/other/infra', workspace_name: 'infra' })],
    })
    const handleSelect = mock(() => {})
    renderList({ currentSessionId: 'parent-far', onSessionSelect: handleSelect }, client)

    fireEvent.click(screen.getByLabelText('Expand 1 agent'))
    fireEvent.click(screen.getByText('code#1'))
    expect(handleSelect).toHaveBeenCalledTimes(1)
    expect((handleSelect.mock.calls[0][0] as SessionResponse).id).toBe('far-1')
    expect(handleSelect.mock.calls[0][1]).toBe('/other/infra')
  })

  it('allows collapsing and expanding subagents via the count pill', async () => {
    const client = seedLeadWithChild({ id: 'parent-collapse-test', title: 'Refactor parser' }, { id: 'sub-789', title: 'Trace AST nodes' })
    renderList({ currentSessionId: 'parent-collapse-test' }, client)

    // Collapsed by default, even though it is currentSessionId
    expect(screen.queryByText('Trace AST nodes')).toBeNull()
    const toggleBtn = screen.getByLabelText('Expand 1 agent')
    expect(toggleBtn).toBeTruthy()
    // The pill is its own control beside the title, not nested in the row
    // button, and there is no chevron gutter before the title.
    expect(toggleBtn.closest('button')).toBe(toggleBtn)
    expect(screen.getByText('Refactor parser').closest('button')?.contains(toggleBtn)).toBe(false)
    expect(toggleBtn.textContent).toContain('1')

    // Expand
    fireEvent.click(toggleBtn)
    expect(screen.getByText('Trace AST nodes')).toBeTruthy()

    // Collapse again: the rows fold away (out of reach at once), then go.
    const timers = useFakeTimers()
    try {
      fireEvent.click(screen.getByLabelText('Collapse 1 agent'))
      expect(screen.getByLabelText('Expand 1 agent')).toBeTruthy()
      expect(screen.getByText('Trace AST nodes').closest('[inert]')).toBeTruthy()
      act(() => timers.tick(300))
      expect(screen.queryByText('Trace AST nodes')).toBeNull()
    } finally {
      timers.restore()
    }
  })

  it('expands the lead when one of its subagents is the open session', async () => {
    const client = seedLeadWithChild({ id: 'parent-open-child', title: 'Port the router' }, { id: 'sub-open-1', title: 'Read the routes' })
    renderList({ currentSessionId: 'sub-open-1' }, client)

    expect(screen.getByText('Read the routes')).toBeTruthy()
    expect(screen.getByLabelText('Collapse 1 agent').getAttribute('aria-expanded')).toBe('true')
  })

  it('opens the row actions for a subagent from its More button', async () => {
    const client = seedLeadWithChild({ id: 'parent-del-test', title: 'Database migration' }, { id: 'sub-del-1', title: 'Check schema' })
    const handleActions = mock(() => {})
    renderList({ currentSessionId: 'parent-del-test', onSessionContextActions: handleActions }, client)

    fireEvent.click(screen.getByLabelText('Expand 1 agent'))
    const subMore = screen.getByLabelText('More actions for agent explorer#1')
    // Row actions and the subagent pill grow on touch (DESIGN.md touch parity).
    expect(subMore.className).toContain('pointer-coarse:size-9')
    expect(screen.getByLabelText(/^More actions for (?!agent )/).className).toContain('pointer-coarse:size-9')
    expect(screen.getByLabelText(/^(Collapse|Expand) 1 agent$/).className).toContain('pointer-coarse:h-9')
    fireEvent.click(subMore)
    expect(handleActions).toHaveBeenCalledTimes(1)
    const target = handleActions.mock.calls[0][0] as SessionResponse
    expect(target.id).toBe('sub-del-1')
    expect(target.parent_session_id).toBe('parent-del-test')
  })
})

describe('WorkspaceSessionList — several checkouts', () => {
  const checkoutRow = (id: string, title: string, workspace: string): SessionResponse => ({
    id,
    title,
    workspace,
    interaction_mode: 'code',
    created_at: '2026-09-01T10:00:00Z',
    updated_at: null,
    agent_name: 'code',
  })

  function renderCheckouts(rows: SessionResponse[], onSelect = mock(() => {})) {
    const client = testQueryClient()
    const paths = ['/repo/project', '/wt/task-a']
    client.setQueryData(queryKeys.session.sessions.checkouts(paths, 'activity'), {
      pages: [{ data: rows, has_more: false, next_cursor: null }],
      pageParams: [null],
    })
    renderList({ path: '/repo/project', paths, checkoutNames: new Map([['/wt/task-a', 'task-a']]), onSessionSelect: onSelect }, client)
    return onSelect
  }

  it('tags sessions from a worktree with its name and leaves main-checkout rows untagged', () => {
    renderCheckouts([
      checkoutRow('w1', 'Worktree work', '/wt/task-a'),
      checkoutRow('m1', 'Main work', '/repo/project'),
    ])

    const worktreeRow = screen.getByText('Worktree work').closest('[data-session-row]') as HTMLElement
    const mainRow = screen.getByText('Main work').closest('[data-session-row]') as HTMLElement
    // The worktree is in the row's tooltip, not drawn on the row at rest.
    expect(worktreeRow.querySelector('[data-checkout-tag]')).toBeNull()
    expect(worktreeRow.querySelector('[data-sidebar-session]')?.getAttribute('title')).toContain('worktree task-a')
    expect(mainRow.querySelector('[data-sidebar-session]')?.getAttribute('title')).not.toContain('worktree')
    // Screen readers hear the checkout as part of the row name.
    expect(screen.getByText('Worktree work').closest('button')?.textContent).toContain('in worktree task-a')
  })

  it('drops rows from other workspaces when an older server ignores the filter', () => {
    renderCheckouts([
      checkoutRow('w1', 'Worktree work', '/wt/task-a'),
      checkoutRow('x1', 'Someone else', '/repo/other'),
    ])

    expect(screen.getByText('Worktree work')).toBeTruthy()
    expect(screen.queryByText('Someone else')).toBeNull()
  })

  it('selects a worktree session with its own workspace path', () => {
    const onSelect = renderCheckouts([checkoutRow('w1', 'Worktree work', '/wt/task-a')])

    fireEvent.click(screen.getByText('Worktree work'))

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0][1]).toBe('/wt/task-a')
  })
})

describe('WorkspaceSessionList — the open session', () => {
  it('lists the open session even when it sits past the loaded page', async () => {
    const client = testQueryClient()
    seedPage(client, [session('s-1', 'Recent one')], { has_more: true, next_cursor: 'c1' })
    client.setQueryData(queryKeys.session.sessions.detail('s-old'), { ...session('s-old', 'Opened from a link'), messages: [] })
    renderList({ currentSessionId: 's-old' }, client)

    expect(await screen.findByText('Opened from a link')).toBeTruthy()
    expect(screen.getByText('Recent one')).toBeTruthy()
  })

  it('lists an open delegated session only under its parent, not again at the top level', async () => {
    const client = testQueryClient()
    const parent: SessionResponse = { ...session('lead-1', 'Port the router'), subagents: [childRow('child-1', 'lead-1', 'explorer#1', 'Read the routes')] }
    seedPage(client, [parent], { has_more: true, next_cursor: 'c1' })
    client.setQueryData(queryKeys.session.team('lead-1'), { team: [member('child-1', 'lead-1', 'explorer#1')] })
    client.setQueryData(queryKeys.session.sessions.detail('child-1'), {
      ...session('child-1', 'explorer#1: Read the routes'),
      parent_session_id: 'lead-1',
      messages: [],
    })
    renderList({ currentSessionId: 'child-1' }, client)

    expect(await screen.findByText('Read the routes')).toBeTruthy()
    expect(screen.queryByText('explorer#1: Read the routes')).toBeNull()
  })

  it('does not list a running delegated session at the top level', () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-2', 'Port the router')])
    renderList({ runningSessions: [{ ...session('child-2', 'explorer#1: Scan'), parent_session_id: 'lead-2', running: true }] }, client)

    expect(screen.getByText('Port the router')).toBeTruthy()
    expect(screen.queryByText('explorer#1: Scan')).toBeNull()
  })

  it('puts an open session beyond the loaded page first when it has the newest activity', async () => {
    const client = testQueryClient()
    const at = (title: string, last: string): SessionResponse => ({ ...session(title, title), last_message_at: last })
    seedPage(client, [at('Newer', '2026-01-02T00:00:00Z'), at('Older', '2026-01-01T00:00:00Z')], { has_more: true, next_cursor: 'c1' })
    client.setQueryData(queryKeys.session.sessions.detail('Used'), { ...at('Used', '2026-01-03T00:00:00Z'), messages: [] })
    renderList({ currentSessionId: 'Used' }, client)

    await screen.findByText('Used')
    const [used, newer, older] = ['Used', 'Newer', 'Older'].map((title) => screen.getByText(title))
    expect(used.compareDocumentPosition(newer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(newer.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('offers Retry when the sessions fail to load', async () => {
    globalThis.fetch = mock(async () => new Response('boom', { status: 500 })) as unknown as typeof fetch
    renderList({ path: '/broken/workspace' })

    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load sessions.")
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByText('No sessions yet')).toBeNull()
  })
})
