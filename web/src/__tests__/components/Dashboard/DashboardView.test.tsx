/**
 * The Dashboard on screen: sessions on one branch share a pill, a narrow
 * main area shows cards, resting on a session opens its peek, the pill's
 * menu narrows the Dashboard, a finished session stays as Done, and with
 * nothing running it says so.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { DashboardView } from '@/components/Dashboard/DashboardView'
import { PEEK_DELAY_MS } from '@/components/Dashboard/SessionCard'
import type { SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'

let width = 1000
const realWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
})
afterAll(() => {
  if (realWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', realWidth)
})
afterEach(cleanup)

const row = (id: string, workspace: string, activity: SessionResponse['activity'], extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id, title: `Task ${id}`, agent_name: null, created_at: new Date().toISOString(), updated_at: null, workspace, activity, ...extra,
})

function setup(active: SessionResponse[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const setActive = (rows: SessionResponse[]) => client.setQueryData(queryKeys.session.sessions.active(), { pages: [{ data: rows, has_more: false, next_cursor: null }], pageParams: [null] })
  setActive(active)
  client.setQueryData(queryKeys.coding.tree(), { chat: { path: '/chat', name: 'Chat' }, repositories: [{ path: '/r/oad', name: 'openagentd', worktrees: [{ path: '/wt/lsp', name: 'lsp', managed: true, kind: 'worktree' }] }] })
  client.setQueryData(queryKeys.coding.status('/r/oad'), { workspace: '/r/oad', name: 'oad', is_git_repo: true, branch: 'main' })
  client.setQueryData(queryKeys.coding.status('/wt/lsp'), { workspace: '/wt/lsp', name: 'lsp', is_git_repo: true, branch: 'oad/lsp-switch' })
  const rootRoute = createRootRoute({ component: () => <DashboardView /> })
  const sessionRoute = createRoute({ getParentRoute: () => rootRoute, path: '$sessionId', component: () => null })
  const router = createRouter({ routeTree: rootRoute.addChildren([sessionRoute]), history: createMemoryHistory({ initialEntries: ['/'] }) })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return { client, router, setActive }
}

const busy = [
  row('a', '/r/oad', 'working', { now: { kind: 'tool', label: 'shell · make verify-v3', tail: 'test ok' } }),
  row('b', '/r/oad', 'needs_input', { parent_session_id: 'a', agent_name: 'explorer#5', now: { kind: 'question', label: 'Asks: Which dates?' } }),
  row('c', '/wt/lsp', 'working'),
]

describe('Dashboard', () => {
  it('points two sessions on one branch to one pill and says what each does now', async () => {
    width = 1000
    setup(busy)
    await screen.findByText('Task a')
    const pills = document.querySelectorAll('[data-dashboard-node]')
    expect(pills).toHaveLength(2)
    expect(within(pills[0] as HTMLElement).getByText('main')).toBeTruthy()
    expect(within(pills[1] as HTMLElement).getByText('worktree')).toBeTruthy()
    expect(screen.getByText('shell · make verify-v3')).toBeTruthy()
    expect(screen.getByText('explorer#5')).toBeTruthy()
    expect(document.querySelectorAll('[data-edge-state]')).toHaveLength(3)
    expect(document.querySelector('[data-edge-state="needs_input"]')).toBeTruthy()
    expect(document.querySelector('[data-dashboard-counts]')?.textContent).toContain('2 working')
  })

  it('shows cards, without curves, when the main area is narrow', async () => {
    width = 600
    setup(busy)
    await screen.findByText('Task a')
    expect(document.querySelector('[data-dashboard-cards]')).toBeTruthy()
    expect(document.querySelector('[data-edge-state]')).toBeNull()
  })

  it('opens a peek on a resting session, with its output and actions, and Escape closes it', async () => {
    width = 1000
    setup(busy)
    const card = (await screen.findByText('Task a')).closest('button')!
    fireEvent.focus(card)
    await act(() => new Promise((resolve) => setTimeout(resolve, PEEK_DELAY_MS + 50)))
    const peek = document.querySelector('[data-dashboard-peek]') as HTMLElement
    expect(peek).toBeTruthy()
    expect(within(peek).getByText('test ok')).toBeTruthy()
    expect(within(peek).getByRole('button', { name: 'Open' })).toBeTruthy()
    expect(within(peek).getByRole('button', { name: 'Stop' })).toBeTruthy()
    expect(within(peek).getByRole('button', { name: 'Changes' })).toBeTruthy()
    fireEvent.keyDown(card, { key: 'Escape' })
    expect(document.querySelector('[data-dashboard-peek]')).toBeNull()
  })

  it('a session that needs you offers Answer, which opens it', async () => {
    width = 1000
    const { router } = setup(busy)
    const card = (await screen.findByText('Task b')).closest('button')!
    fireEvent.focus(card)
    await act(() => new Promise((resolve) => setTimeout(resolve, PEEK_DELAY_MS + 50)))
    fireEvent.click(within(document.querySelector('[data-dashboard-peek]') as HTMLElement).getByRole('button', { name: 'Answer' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/b'))
  })

  it('narrows to a repository from its name, and Clear shows everything again', async () => {
    width = 1000
    setup([...busy, row('q', '/chat', 'working')])
    fireEvent.click(await screen.findByRole('button', { name: 'Only openagentd' }))
    expect(screen.queryByText('Task q')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Show everything/ }))
    expect(screen.getByText('Task q')).toBeTruthy()
  })

  it('keeps a finished session as Done', async () => {
    width = 1000
    const { setActive } = setup(busy)
    await screen.findByText('Task c')
    act(() => setActive(busy.slice(0, 2)))
    await waitFor(() => expect(document.querySelector('[data-dashboard-card][data-state="done"]')).toBeTruthy())
    expect(screen.getByText('Done')).toBeTruthy()
  })

  it('says nothing is running when nothing is', async () => {
    width = 1000
    setup([row('idle', '/r/oad', 'idle')])
    expect(await screen.findByText('Nothing running')).toBeTruthy()
  })
})
