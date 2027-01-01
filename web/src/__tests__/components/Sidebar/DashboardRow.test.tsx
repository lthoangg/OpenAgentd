import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { DashboardRow, dashboardSummary } from '@/components/Sidebar/DashboardRow'
import type { SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'

afterEach(cleanup)

const row = (id: string, activity: SessionResponse['activity']): SessionResponse => ({ id, title: id, agent_name: null, created_at: null, updated_at: null, workspace: '/w', activity })

describe('the sidebar Dashboard row', () => {
  it('says what runs in a few words', () => {
    expect(dashboardSummary({ working: 4, needs_input: 2, waiting: 2 })).toBe('4 working, 2 need you')
    expect(dashboardSummary({ working: 4, needs_input: 2, waiting: 2 }, true)).toBe('4 working, 2 waiting, 2 need you')
    // What only waits is named when nothing works.
    expect(dashboardSummary({ working: 0, needs_input: 1, waiting: 2 })).toBe('2 waiting, 1 needs you')
    expect(dashboardSummary({ working: 0, needs_input: 0, waiting: 0 })).toBe('')
  })

  it('opens /dashboard, and is selected while it is shown', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.active(), { pages: [{ data: [row('a', 'working'), row('b', 'waiting'), row('c', 'needs_input')], has_more: false, next_cursor: null }], pageParams: [null] })
    const rootRoute = createRootRoute({ component: () => <DashboardRow /> })
    const dash = createRoute({ getParentRoute: () => rootRoute, path: '/dashboard', component: () => null })
    const router = createRouter({ routeTree: rootRoute.addChildren([dash]), history: createMemoryHistory({ initialEntries: ['/'] }) })
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    const button = await screen.findByRole('button', { name: 'Dashboard, 1 working, 1 waiting, 1 needs you' })
    expect(button.textContent).toBe('Dashboard1 working, 1 needs you')
    expect(button.getAttribute('aria-current')).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'))
  })

  it('says nothing about what runs until the sessions are read', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
    const rootRoute = createRootRoute({ component: () => <DashboardRow /> })
    const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) })
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    expect((await screen.findByRole('button', { name: 'Dashboard' })).textContent).toBe('Dashboard')
  })

  it('is selected while the Dashboard is shown', async () => {
    const client = new QueryClient()
    const rootRoute = createRootRoute({ component: () => <DashboardRow current /> })
    const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/'] }) })
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
    expect((await screen.findByRole('button', { name: /Dashboard/ })).getAttribute('aria-current')).toBe('page')
  })
})
