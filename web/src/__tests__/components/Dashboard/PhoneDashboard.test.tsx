/**
 * The Dashboard on a phone: ‹ Sessions and the counts over touch cards; a
 * tap does what a session needs from you or opens its chat, a long press
 * offers Open, Changes and Stop, and with nothing running it says so.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { PhoneDashboard } from '@/components/Dashboard/PhoneDashboard'
import { APP_EVENTS } from '@/lib/app-events'
import { useAgentStore } from '@/stores/useAgentStore'
import type { SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { saveLastWorkspace } from '@/utils/workspace'

afterEach(() => {
  cleanup()
  useAgentStore.setState({ sessionId: null, _workspace: null })
  localStorage.clear()
})

const row = (id: string, workspace: string, activity: SessionResponse['activity'], extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id, title: `Task ${id}`, agent_name: null, created_at: new Date().toISOString(), updated_at: null, workspace, activity, ...extra,
})

function setup(active: SessionResponse[], { branchRead = true } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.session.sessions.active(), { pages: [{ data: active, has_more: false, next_cursor: null }], pageParams: [null] })
  client.setQueryData(queryKeys.coding.tree(), { chat: { path: '/chat', name: 'Chat' }, repositories: [{ path: '/r/oad', name: 'openagentd', worktrees: [] }] })
  if (branchRead) client.setQueryData(queryKeys.coding.status('/r/oad'), { workspace: '/r/oad', name: 'oad', is_git_repo: true, branch: 'main' })
  const onBack = mock(() => {})
  const rootRoute = createRootRoute({ component: () => <PhoneDashboard active onBack={onBack} /> })
  const sessionRoute = createRoute({ getParentRoute: () => rootRoute, path: '$sessionId', component: () => null })
  const router = createRouter({ routeTree: rootRoute.addChildren([sessionRoute]), history: createMemoryHistory({ initialEntries: ['/'] }) })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return { router, onBack, client }
}

const busy = [
  row('a', '/r/oad', 'working', { now: { kind: 'tool', label: 'shell · bun test' } }),
  row('p', '/r/oad', 'needs_input', { plan_review: true, now: { kind: 'question', label: 'Plan waits for your review' } }),
  row('c', '/chat', 'working'),
]

// After the checkout's branch is read: the card then sits under its branch for good.
const card = async (title: string) => {
  await screen.findByText('main')
  return screen.getByText(title).closest('button')!
}

async function longPress(target: HTMLElement) {
  fireEvent.pointerDown(target, { pointerType: 'touch', clientX: 20, clientY: 20 })
  return waitFor(() => {
    const sheet = document.querySelector('[data-bottom-sheet]') as HTMLElement | null
    if (!sheet) throw new Error('no action sheet yet')
    return sheet
  }, { timeout: 1500 })
}

describe('PhoneDashboard', () => {
  it('shows ‹ Sessions, the counts and touch cards, with no menus, peek or hover buttons', async () => {
    const { onBack } = setup(busy)
    await screen.findByText('Task a')
    expect(screen.getAllByText('Dashboard').length).toBeGreaterThan(0)
    expect(document.querySelector('[data-dashboard-counts]')?.textContent).toContain('2 working')
    expect(document.querySelector('[data-dashboard-cards]')).toBeTruthy()
    expect(document.querySelector('[data-dashboard-quick]')).toBeNull()
    expect(screen.queryByRole('button', { name: /^More for/ })).toBeNull()
    fireEvent.keyDown(await card('Task a'), { key: ' ' })
    expect(document.querySelector('[data-dashboard-peek]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Sessions' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('opens the chat on a tap when a session needs nothing, even in a Git checkout', async () => {
    const { router } = setup(busy)
    fireEvent.click(await card('Task a'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/a'))
  })

  it('keeps a card in place when its checkout\'s branch arrives, instead of drawing it again', async () => {
    const { client } = setup(busy, { branchRead: false })
    const before = (await screen.findByText('Task a')).closest('button')!
    await act(async () => {
      await client.cancelQueries({ queryKey: queryKeys.coding.status('/r/oad') })
      client.setQueryData(queryKeys.coding.status('/r/oad'), { workspace: '/r/oad', name: 'oad', is_git_repo: true, branch: 'main' })
      await client.invalidateQueries({ queryKey: ['dashboard-statuses'] })
    })
    expect(await card('Task a')).toBe(before)
  })

  it('opens the chat, then its plan view, on Review plan', async () => {
    const { router } = setup(busy)
    const opened = mock(() => {})
    window.addEventListener(APP_EVENTS.openPlan, opened)
    try {
      await card('Task p')
      fireEvent.click(screen.getByRole('button', { name: 'Review plan' }))
      await waitFor(() => expect(router.state.location.pathname).toBe('/p'))
      expect(opened).not.toHaveBeenCalled()
      // The chat loads that session and its workspace: the plan opens over it.
      act(() => useAgentStore.setState({ sessionId: 'p', _workspace: '/r/oad' }))
      await waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
    } finally {
      window.removeEventListener(APP_EVENTS.openPlan, opened)
    }
  })

  it('offers Open, Changes and Stop on a long press; Stop is red and Changes only in Git', async () => {
    const { router } = setup(busy)
    const sheet = await longPress(await card('Task a'))
    const rows = within(sheet).getAllByRole('button').map((b) => b.textContent)
    expect(rows).toEqual(['Open', 'Changes', 'Stop'])
    expect(within(sheet).getByRole('button', { name: 'Stop' }).className).toContain('oa-menu-item-danger')
    const changes = mock(() => {})
    window.addEventListener(APP_EVENTS.openChanges, changes)
    try {
      useAgentStore.setState({ sessionId: 'a', _workspace: '/r/oad' })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Changes' }))
      await waitFor(() => expect(router.state.location.pathname).toBe('/a'))
      await waitFor(() => expect(changes).toHaveBeenCalledTimes(1))
    } finally {
      window.removeEventListener(APP_EVENTS.openChanges, changes)
    }
  })

  it('leaves Changes off outside Git and Stop off a session that waits on you', async () => {
    setup(busy)
    const chat = await longPress(await card('Task c'))
    expect(within(chat).getAllByRole('button').map((b) => b.textContent)).toEqual(['Open', 'Stop'])
    cleanup()
    setup(busy)
    const plan = await longPress(await card('Task p'))
    expect(within(plan).getAllByRole('button').map((b) => b.textContent)).toEqual(['Open', 'Changes'])
  })

  it('says nothing is running when nothing is', async () => {
    setup([])
    expect(await screen.findByText('Nothing running')).toBeTruthy()
    expect(document.querySelector('[data-dashboard-counts]')).toBeNull()
  })

  it('opens a new session in Chat from New session when no workspace was used last', async () => {
    const { router } = setup([])
    fireEvent.click(await screen.findByRole('button', { name: 'New session' }))
    await waitFor(() => expect(router.state.location.search).toEqual({ workspace: '/chat' }))
    expect(router.state.location.pathname).toBe('/')
  })

  it('opens New session in the workspace used last', async () => {
    saveLastWorkspace('/r/oad')
    const { router } = setup([])
    fireEvent.click(await screen.findByRole('button', { name: 'New session' }))
    await waitFor(() => expect(router.state.location.search).toEqual({ workspace: '/r/oad' }))
  })
})
