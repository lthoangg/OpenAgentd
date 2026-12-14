import { describe, it, expect, mock, afterEach } from 'bun:test'
import type { ComponentProps } from 'react'
import { screen, cleanup, fireEvent } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { WorkspaceSessionList } from '@/components/Sidebar/WorkspaceSessionList'
import type { SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'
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

  it('holds no placeholder rows on the page, whose tree waits behind one placeholder', () => {
    globalThis.fetch = mock(() => new Promise<Response>(() => {})) as unknown as typeof fetch
    const { container } = renderList({ path: '/page-loading/workspace', limit: 3 })
    expect(container.querySelector('[data-workspace-loading]')).not.toBeNull()
    expect(screen.queryByRole('status', { name: 'Loading sessions' })).toBeNull()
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

/** A delegated session as the session list carries it: a row like any other, with its sender named. */
const childRow = (id: string, parent: string, handle: string, extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id,
  parent_session_id: parent,
  title: handle,
  workspace: '/test/workspace',
  created_at: new Date().toISOString(),
  updated_at: null,
  agent_name: handle,
  ...extra,
})

describe('WorkspaceSessionList — delegated sessions', () => {
  it('lists a delegated session as a row beside its sender, with no pill or fold, and selects it on click', () => {
    const client = testQueryClient()
    seedPage(client, [
      childRow('sub-456', 'parent-123', 'explorer#1', { last_message_at: '2026-09-01T10:30:00Z' }),
      session('parent-123', 'Implement feature X', { last_message_at: '2026-09-01T10:00:00Z' }),
    ])
    const handleSelect = mock(() => {})
    renderList({ currentSessionId: 'parent-123', onSessionSelect: handleSelect }, client)

    expect(screen.getByText('Implement feature X')).toBeTruthy()
    expect(screen.queryByLabelText(/^(Expand|Collapse) \d+ agents?$/)).toBeNull()
    expect(document.querySelector('[data-count-chip]')).toBeNull()
    const titles = screen.getAllByText(/^(explorer#1|Implement feature X)$/).map((node) => node.textContent)
    expect(titles).toEqual(['explorer#1', 'Implement feature X'])

    fireEvent.click(screen.getByText('explorer#1'))
    expect(handleSelect).toHaveBeenCalledTimes(1)
    const selected = handleSelect.mock.calls[0][0] as SessionResponse
    expect(selected).toMatchObject({ id: 'sub-456', parent_session_id: 'parent-123' })
    expect(handleSelect.mock.calls[0][1]).toBe('/test/workspace')
  })

  it('opens a delegated session that runs in another workspace in that workspace', () => {
    const client = testQueryClient()
    seedPage(client, [childRow('far-1', 'parent-far', 'code#1', { workspace: '/other/infra' })], { path: '/other/infra' })
    const handleSelect = mock(() => {})
    renderList({ path: '/other/infra', onSessionSelect: handleSelect }, client)

    fireEvent.click(screen.getByText('code#1'))
    expect(handleSelect).toHaveBeenCalledTimes(1)
    expect((handleSelect.mock.calls[0][0] as SessionResponse).id).toBe('far-1')
    expect(handleSelect.mock.calls[0][1]).toBe('/other/infra')
  })

  it('opens the row actions for a delegated session from its More button', () => {
    const client = testQueryClient()
    seedPage(client, [childRow('sub-del-1', 'parent-del-test', 'explorer#1')])
    const handleActions = mock(() => {})
    renderList({ onSessionContextActions: handleActions }, client)

    const more = screen.getByLabelText('More actions for explorer#1')
    // Row actions grow on touch (DESIGN.md touch parity).
    expect(more.className).toContain('pointer-coarse:size-9')
    fireEvent.click(more)
    expect(handleActions).toHaveBeenCalledTimes(1)
    expect(handleActions.mock.calls[0][0]).toMatchObject({ id: 'sub-del-1', parent_session_id: 'parent-del-test' })
  })
})

describe('WorkspaceSessionList — several checkouts', () => {
  const checkoutRow = (id: string, title: string, workspace: string): SessionResponse => ({
    id,
    title,
    workspace,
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

  it('lists an open delegated session that sits past the loaded page, like any other', async () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-1', 'Port the router')], { has_more: true, next_cursor: 'c1' })
    client.setQueryData(queryKeys.session.sessions.detail('child-1'), { ...childRow('child-1', 'lead-1', 'explorer#1'), messages: [] })
    renderList({ currentSessionId: 'child-1' }, client)

    expect(await screen.findByText('explorer#1')).toBeTruthy()
    expect(screen.getByText('Port the router')).toBeTruthy()
  })

  it('lists a running delegated session while the workspace is folded, with the other working sessions', () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-2', 'Port the router')])
    renderList({ collapsed: true, runningSessions: [childRow('child-2', 'lead-2', 'explorer#1', { running: true })] }, client)

    expect(screen.getByText('explorer#1')).toBeTruthy()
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
