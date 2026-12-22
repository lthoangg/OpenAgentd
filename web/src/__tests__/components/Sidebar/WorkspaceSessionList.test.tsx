import { describe, it, expect, mock, afterEach, beforeEach } from 'bun:test'
import type { ComponentProps } from 'react'
import { screen, cleanup, fireEvent } from '@testing-library/react'
import type { QueryClient } from '@tanstack/react-query'
import { WorkspaceSessionList } from '@/components/Sidebar/WorkspaceSessionList'
import type { SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { useSidebarViewStore } from '@/stores/useSidebarViewStore'
import { useAgentStore } from '@/stores/useAgentStore'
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

/** An agent session (started with `team`) as the lead's agents list carries it. */
const childRow = (id: string, parent: string, handle: string, extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id,
  parent_session_id: parent,
  title: `${handle} task`,
  workspace: '/test/workspace',
  created_at: new Date().toISOString(),
  updated_at: null,
  agent_name: handle,
  ...extra,
})

/** Seeds a lead's agents, as the fold reads them. */
function seedAgents(client: QueryClient, lead: string, data: SessionResponse[]) {
  client.setQueryData(queryKeys.session.sessions.agents(lead), { pages: [{ data, has_more: false, next_cursor: null }], pageParams: [null] })
}

describe('WorkspaceSessionList — agent sessions', () => {
  beforeEach(() => {
    useSidebarViewStore.setState({ unfoldedLeads: [] })
    useAgentStore.setState({ sessionId: null, parentSessionId: null })
  })

  it("folds a lead's agents under its chip, and unfolds them on a click", () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-1', 'Implement feature X', { agents: { count: 2 } })])
    seedAgents(client, 'lead-1', [childRow('a-1', 'lead-1', 'explorer#1'), childRow('a-2', 'lead-1', 'agent#2')])
    const handleSelect = mock(() => {})
    renderList({ onSessionSelect: handleSelect }, client)

    const chip = screen.getByRole('button', { name: 'Show 2 agents of Implement feature X' })
    expect(chip.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('explorer#1 task')).toBeNull()

    fireEvent.click(chip)
    expect(screen.getByRole('button', { name: 'Fold 2 agents of Implement feature X' }).getAttribute('aria-expanded')).toBe('true')
    const titles = screen.getAllByText(/task$/).map((node) => node.textContent)
    // Newest first; the server sends them oldest first.
    expect(titles).toEqual(['agent#2 task', 'explorer#1 task'])
    const agentRow = screen.getByText('explorer#1 task').closest('[data-session-row]') as HTMLElement
    expect(agentRow.querySelector('[data-agent-handle]')?.textContent).toBe('explorer#1')
    expect(agentRow.closest('[data-lead-agents="lead-1"]')).not.toBeNull()
    // Remembered on this device.
    expect(useSidebarViewStore.getState().unfoldedLeads).toEqual(['lead-1'])

    fireEvent.click(screen.getByText('explorer#1 task'))
    expect(handleSelect).toHaveBeenCalledTimes(1)
    expect(handleSelect.mock.calls[0][0]).toMatchObject({ id: 'a-1', parent_session_id: 'lead-1' })
    expect(handleSelect.mock.calls[0][1]).toBe('/test/workspace')
  })

  it('marks the chip while an agent works, and with the needs-you dot when one waits', () => {
    const client = testQueryClient()
    seedPage(client, [
      session('lead-run', 'Busy lead', { agents: { count: 1, running: true } }),
      session('lead-ask', 'Asking lead', { agents: { count: 3, running: true, needs_you: true } }),
      session('lone', 'No agents'),
    ])
    renderList({}, client)

    expect(screen.getByRole('button', { name: 'Show 1 agent of Busy lead, working' })).toBeTruthy()
    const asking = screen.getByRole('button', { name: 'Show 3 agents of Asking lead, one needs you' })
    expect(asking.querySelector('[data-agents-needs-you]')).not.toBeNull()
    expect(document.querySelectorAll('[data-count-chip]').length).toBe(2)
  })

  it("unfolds the lead of the open agent and marks the agent's row", () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-3', 'Port the router', { agents: { count: 1 } })], { has_more: true, next_cursor: 'c1' })
    seedAgents(client, 'lead-3', [childRow('child-3', 'lead-3', 'explorer#1')])
    client.setQueryData(['session', 'leads', 'lead-3'], ['lead-3'])
    useAgentStore.setState({ sessionId: 'child-3', parentSessionId: 'lead-3' })
    renderList({ currentSessionId: 'child-3' }, client)

    const row = screen.getByText('explorer#1 task').closest('[data-sidebar-session]') as HTMLElement
    expect(row.getAttribute('aria-current')).toBe('page')
    expect(useSidebarViewStore.getState().unfoldedLeads).toEqual(['lead-3'])
    // Under its lead only, not a row of its own past the loaded page.
    expect(screen.getAllByText('explorer#1 task').length).toBe(1)
  })

  it("leaves a running agent out of a folded workspace: its lead's chip shows it", () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-2', 'Port the router')])
    renderList({ collapsed: true, runningSessions: [childRow('child-2', 'lead-2', 'explorer#1', { running: true })] }, client)

    expect(screen.queryByText('explorer#1 task')).toBeNull()
  })

  it('names the workspace of an agent that works in another one', () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-far', 'Ship infra', { agents: { count: 1 } })])
    seedAgents(client, 'lead-far', [childRow('far-1', 'lead-far', 'code#1', { workspace: '/other/infra', title: 'code#1: task' })])
    useSidebarViewStore.setState({ unfoldedLeads: ['lead-far'] })
    const handleSelect = mock(() => {})
    renderList({ onSessionSelect: handleSelect }, client)

    // The title's handle prefix moves to the end of the row.
    const row = screen.getByText('task').closest('[data-session-row]') as HTMLElement
    expect(row.querySelector('[data-agent-handle]')?.textContent).toBe('code#1 · infra')
    fireEvent.click(screen.getByText('task'))
    expect(handleSelect.mock.calls[0][1]).toBe('/other/infra')
  })

  it("folds an agent's own agents under it, one more indent", () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-n', 'Nested lead', { agents: { count: 1 } })])
    seedAgents(client, 'lead-n', [childRow('mid', 'lead-n', 'agent#1', { agents: { count: 1 } })])
    seedAgents(client, 'mid', [childRow('deep', 'mid', 'agent#9')])
    useSidebarViewStore.setState({ unfoldedLeads: ['lead-n', 'mid'] })
    renderList({}, client)

    const deep = screen.getByText('agent#9 task').closest('[data-lead-agents="mid"]') as HTMLElement
    expect(deep.parentElement?.closest('[data-lead-agents="lead-n"]')).not.toBeNull()
  })

  it("folds only the agent whose chip is clicked, not its lead", () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-f', 'Fold lead', { agents: { count: 1 } })])
    seedAgents(client, 'lead-f', [childRow('mid-f', 'lead-f', 'explorer#1', { agents: { count: 1 } })])
    seedAgents(client, 'mid-f', [childRow('deep-f', 'mid-f', 'agent#3')])
    const handleSelect = mock(() => {})
    renderList({ onSessionSelect: handleSelect }, client)

    fireEvent.click(screen.getByRole('button', { name: 'Show 1 agent of Fold lead' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 agent of explorer#1 task' }))
    expect(useSidebarViewStore.getState().unfoldedLeads).toEqual(['mid-f', 'lead-f'])

    fireEvent.click(screen.getByRole('button', { name: 'Fold 1 agent of explorer#1 task' }))
    expect(useSidebarViewStore.getState().unfoldedLeads).toEqual(['lead-f'])
    expect(screen.getByRole('button', { name: 'Fold 1 agent of Fold lead' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('explorer#1 task')).toBeTruthy()
    // The chip's click stays on the chip: no row opens.
    expect(handleSelect).not.toHaveBeenCalled()
  })

  it('opens the row actions for an agent from its More button', () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-del', 'Lead', { agents: { count: 1 } })])
    seedAgents(client, 'lead-del', [childRow('sub-del-1', 'lead-del', 'explorer#1')])
    useSidebarViewStore.setState({ unfoldedLeads: ['lead-del'] })
    const handleActions = mock(() => {})
    renderList({ onSessionContextActions: handleActions }, client)

    fireEvent.click(screen.getByLabelText('More actions for explorer#1 task'))
    expect(handleActions.mock.calls[0][0]).toMatchObject({ id: 'sub-del-1', parent_session_id: 'lead-del' })
  })

  it('shows the newest five agents, the open and working ones, and Show more for the rest', () => {
    const client = testQueryClient()
    seedPage(client, [session('lead-big', 'Big team', { agents: { count: 9 } })])
    // Oldest first, as the server sends them; a1 is open, a2 works.
    seedAgents(client, 'lead-big', Array.from({ length: 9 }, (_, i) =>
      childRow(`big-${i + 1}`, 'lead-big', `a${i + 1}`, i === 1 ? { running: true } : {})))
    useSidebarViewStore.setState({ unfoldedLeads: ['lead-big'] })
    renderList({ currentSessionId: 'big-1' }, client)

    const titles = () => screen.getAllByText(/^a\d task$/).map((node) => node.textContent)
    expect(titles()).toEqual(['a9 task', 'a8 task', 'a7 task', 'a6 task', 'a5 task', 'a2 task', 'a1 task'])
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
    expect(titles().length).toBe(9)
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(titles().length).toBe(7)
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

  function renderCheckouts(rows: SessionResponse[], onSelect = mock(() => {}), draftWorkspace: string | null = null) {
    const client = testQueryClient()
    const paths = ['/repo/project', '/wt/task-a']
    client.setQueryData(queryKeys.session.sessions.checkouts(paths, 'activity'), {
      pages: [{ data: rows, has_more: false, next_cursor: null }],
      pageParams: [null],
    })
    renderList({ path: '/repo/project', paths, checkoutNames: new Map([['/wt/task-a', 'task-a']]), draftWorkspace, onSessionSelect: onSelect }, client)
    return onSelect
  }

  it('tags sessions from a worktree with its name and leaves main-checkout rows untagged', () => {
    renderCheckouts([
      checkoutRow('w1', 'Worktree work', '/wt/task-a'),
      checkoutRow('m1', 'Main work', '/repo/project'),
    ])

    const worktreeRow = screen.getByText('Worktree work').closest('[data-session-row]') as HTMLElement
    const mainRow = screen.getByText('Main work').closest('[data-session-row]') as HTMLElement
    expect(worktreeRow.querySelector('[data-checkout-tag]')?.textContent).toBe('task-a')
    expect(mainRow.querySelector('[data-checkout-tag]')).toBeNull()
    // Screen readers hear the checkout as part of the row name.
    expect(screen.getByText('Worktree work').closest('button')?.textContent).toContain('in task-a')
  })

  it('names the folder of a new-session draft, unless it is the main checkout', () => {
    renderCheckouts([], undefined, '/wt/task-a')
    expect(document.querySelector('[data-draft-session]')?.textContent).toBe('New sessiontask-a')
    cleanup()

    renderCheckouts([], undefined, '/repo/project')
    expect(document.querySelector('[data-draft-session]')?.textContent).toBe('New session')
    cleanup()

    renderCheckouts([])
    expect(document.querySelector('[data-draft-session]')).toBeNull()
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

/** A run of automation `task` in `/test/workspace`, titled as the scheduler titles it. */
const runRow = (id: string, task: string, n: number, extra: Partial<SessionResponse> = {}): SessionResponse =>
  session(id, `Run ${n}`, { scheduled_task_name: task, ...extra })

describe('WorkspaceSessionList — automation runs', () => {
  beforeEach(() => {
    useSidebarViewStore.setState({ unfoldedLeads: [] })
    useAgentStore.setState({ sessionId: null, parentSessionId: null })
  })

  it('shows an automation as one row named after it, and folds its runs under its chip', () => {
    const client = testQueryClient()
    seedPage(client, [
      runRow('r-3', 'Nightly tests', 3, { automation: { name: 'Nightly tests', runs: 3, needs_you: true } }),
      session('mine', 'Fix the thing'),
    ])
    client.setQueryData(queryKeys.session.sessions.runs('/test/workspace', 'Nightly tests'), {
      pages: [{ data: [runRow('r-3', 'Nightly tests', 3), runRow('r-2', 'Nightly tests', 2), runRow('r-1', 'Nightly tests', 1)], has_more: false, next_cursor: null }],
      pageParams: [null],
    })
    const handleSelect = mock(() => {})
    renderList({ onSessionSelect: handleSelect }, client)

    expect(screen.getByText('Nightly tests')).toBeTruthy()
    expect(screen.queryByText('Run 3')).toBeNull()
    const chip = screen.getByRole('button', { name: 'Show 3 runs of Nightly tests, one needs you' })
    expect(chip.querySelector('[data-runs-needs-you]')).not.toBeNull()

    fireEvent.click(chip)
    expect(screen.getByRole('button', { name: 'Fold 3 runs of Nightly tests, one needs you' }).getAttribute('aria-expanded')).toBe('true')
    const fold = screen.getByText('Run 1').closest('[data-automation-runs="Nightly tests"]') as HTMLElement
    expect(fold).not.toBeNull()
    // Newest first, each by its number alone: the row above names the automation.
    expect(Array.from(fold.querySelectorAll('[data-session-row]')).map((row) => row.textContent?.match(/Run \d/)?.[0])).toEqual(['Run 3', 'Run 2', 'Run 1'])
    expect(useSidebarViewStore.getState().unfoldedLeads).toEqual(['automation:/test/workspace:Nightly tests'])

    fireEvent.click(screen.getByText('Run 2'))
    expect(handleSelect.mock.calls[0][0]).toMatchObject({ id: 'r-2' })
  })

  it('has no chip for an automation with one run, and names a run outside its fold', () => {
    const client = testQueryClient()
    seedPage(client, [
      runRow('only', 'Weekly digest', 1, { automation: { name: 'Weekly digest', runs: 1 } }),
      // A run in a list that does not fold (an older server): it says whose run it is.
      runRow('loose', 'PR triage', 4),
    ])
    renderList({}, client)
    expect(screen.getByText('Weekly digest')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /runs of Weekly digest/ })).toBeNull()
    expect(screen.getByText('PR triage · Run 4')).toBeTruthy()
  })
})
