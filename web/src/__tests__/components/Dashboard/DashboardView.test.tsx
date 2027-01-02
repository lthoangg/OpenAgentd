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
import { resetRememberedPan } from '@/components/Dashboard/usePan'
import { useDashboardCanvasStore } from '@/stores/useDashboardCanvasStore'
import { useUnreadStore } from '@/stores/useUnreadStore'
import type { SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'

let width = 1000
// The ground is 1000×600 and the diagram 1200×1000, so it can move either way.
const sizes: Record<string, number> = { clientWidth: 0, clientHeight: 600, offsetWidth: 1200, offsetHeight: 1000 }
const real = Object.fromEntries(Object.keys(sizes).map((key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)]))
beforeAll(() => {
  for (const key of Object.keys(sizes)) Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => (key === 'clientWidth' ? width : sizes[key]) })
})
afterAll(() => {
  for (const [key, descriptor] of Object.entries(real)) if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor)
})
afterEach(() => {
  cleanup()
  resetRememberedPan()
  useDashboardCanvasStore.setState({ request: null })
  useUnreadStore.setState({ ids: [], failed: [] })
})

const row = (id: string, workspace: string, activity: SessionResponse['activity'], extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id, title: `Task ${id}`, agent_name: null, created_at: new Date().toISOString(), updated_at: null, workspace, activity, ...extra,
})

const recentKey = queryKeys.session.sessions.chats()

function setup(active: SessionResponse[], props: Parameters<typeof DashboardView>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const setActive = (rows: SessionResponse[]) => client.setQueryData(queryKeys.session.sessions.active(), { pages: [{ data: rows, has_more: false, next_cursor: null }], pageParams: [null] })
  setActive(active)
  client.setQueryData(recentKey, { pages: [{ data: [], has_more: false, next_cursor: null }], pageParams: [null] })
  client.setQueryData(queryKeys.coding.tree(), { chat: { path: '/chat', name: 'Chat' }, repositories: [{ path: '/r/oad', name: 'openagentd', worktrees: [{ path: '/wt/lsp', name: 'lsp', managed: true, kind: 'worktree' }] }] })
  client.setQueryData(queryKeys.coding.status('/r/oad'), { workspace: '/r/oad', name: 'oad', is_git_repo: true, branch: 'main' })
  client.setQueryData(queryKeys.coding.status('/wt/lsp'), { workspace: '/wt/lsp', name: 'lsp', is_git_repo: true, branch: 'oad/lsp-switch' })
  const rootRoute = createRootRoute({ component: () => <DashboardView {...props} /> })
  const sessionRoute = createRoute({ getParentRoute: () => rootRoute, path: '$sessionId', component: () => null })
  const router = createRouter({ routeTree: rootRoute.addChildren([sessionRoute]), history: createMemoryHistory({ initialEntries: ['/'] }) })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  return { client, router, setActive }
}

const busy = [
  row('a', '/r/oad', 'working', { now: { kind: 'tool', label: 'shell make verify-backend', since: Date.now() - 133_000, tail: 'test ok' } }),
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
    expect(screen.getByText('shell make verify-backend')).toBeTruthy()
    expect(screen.getByText('explorer#5')).toBeTruthy()
    expect(document.querySelectorAll('[data-edge-state]')).toHaveLength(3)
    expect(document.querySelector('[data-edge-state="needs_input"]')).toBeTruthy()
    expect(document.querySelector('[data-dashboard-counts]')?.textContent).toContain('2 working')
  })

  it('times the command on the second line, and keeps the code font to commands', async () => {
    width = 1000
    setup(busy)
    const frame = (await screen.findByText('Task a')).closest('[data-dashboard-session]')!
    expect(frame.querySelector('[data-dashboard-ran]')?.textContent).toMatch(/^2m 1[345]s$/)
    expect(screen.getByText('shell make verify-backend').className).toContain('font-mono')
    expect(screen.getByText('Asks: Which dates?').className).not.toContain('font-mono')
    expect(screen.getByText('Task b').closest('[data-dashboard-session]')!.querySelector('[data-dashboard-ran]')).toBeNull()
  })

  it('shows one box per repository when narrow, with an agent under its lead and the branch it works on', async () => {
    width = 600
    setup([busy[0]!, row('ag', '/wt/lsp', 'working', { parent_session_id: 'a', agent_name: 'agent#1' })])
    await screen.findByText('agent#1 on oad/lsp-switch')
    expect(screen.getAllByText('openagentd')).toHaveLength(1)
    const titles = [...document.querySelectorAll('[data-dashboard-session]')].map((el) => el.getAttribute('data-dashboard-session'))
    expect(titles).toEqual(['a', 'ag'])
  })

  it('shows cards, without curves, when the main area is narrow', async () => {
    width = 600
    setup(busy)
    await screen.findByText('Task a')
    expect(document.querySelector('[data-dashboard-cards]')).toBeTruthy()
    expect(document.querySelector('[data-edge-state]')).toBeNull()
  })

  it('shows no buttons on hover, opens a peek with Space, with its output and actions, and Escape closes it', async () => {
    width = 1000
    setup(busy)
    const card = (await screen.findByText('Task a')).closest('button')!
    // A hover opens no peek and adds no buttons: Open, Stop and Changes are in the menu and the peek.
    const frame = card.closest('[data-dashboard-session]')!
    fireEvent.pointerEnter(frame)
    await act(() => new Promise((resolve) => setTimeout(resolve, PEEK_DELAY_MS + 50)))
    expect(document.querySelector('[data-dashboard-peek]')).toBeNull()
    expect(within(frame as HTMLElement).getAllByRole('button')).toEqual([card])
    fireEvent.keyDown(card, { key: ' ' })
    const peek = document.querySelector('[data-dashboard-peek]') as HTMLElement
    expect(peek).toBeTruthy()
    expect(within(peek).getByText('test ok')).toBeTruthy()
    expect(within(peek).getByRole('button', { name: 'Open' })).toBeTruthy()
    expect(within(peek).getByRole('button', { name: 'Stop' })).toBeTruthy()
    expect(within(peek).getByRole('button', { name: 'Changes' })).toBeTruthy()
    fireEvent.keyDown(card, { key: 'Escape' })
    expect(document.querySelector('[data-dashboard-peek]')).toBeNull()
  })

  it('selects a branch with a click: its sessions stay lit, the rest dim, until it is cleared', async () => {
    width = 1000
    setup(busy)
    await screen.findByText('Task a')
    const main = screen.getByRole('button', { name: 'openagentd, main: 2 sessions' })
    const frame = (title: string) => screen.getByText(title).closest('[data-dashboard-card-frame]')!
    const dimmed = (title: string) => frame(title).className.includes('opacity-55')
    fireEvent.click(main)
    expect(main.getAttribute('aria-pressed')).toBe('true')
    expect([dimmed('Task a'), dimmed('Task b'), dimmed('Task c')]).toEqual([false, false, true])
    // Click it again: cleared.
    fireEvent.click(main)
    expect(dimmed('Task c')).toBe(false)
    // Escape clears it, and so does a click on empty space.
    fireEvent.click(main)
    fireEvent.keyDown(main, { key: 'Escape' })
    expect(main.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(main)
    fireEvent.click(ground())
    expect(main.getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the branch menu on its ⋯: changes, a terminal and the filter', async () => {
    width = 1000
    setup(busy)
    fireEvent.click(await screen.findByRole('button', { name: 'More for openagentd, main' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Show changes', 'Open a terminal here', 'Only this branch'])
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Only this branch' }))
    await waitFor(() => expect(screen.queryByText('Task c')).toBeNull())
  })

  it('a session that asks a question shows Answer at rest, which opens it', async () => {
    width = 1000
    const { router } = setup(busy)
    await screen.findByText('Task b')
    // One action at rest, on the card that needs you only.
    expect(screen.getAllByRole('button', { name: /^(Answer|Approve|Review plan)$/ }).map((b) => b.textContent)).toEqual(['Answer'])
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/b'))
  })

  it('Review plan keeps the Dashboard and asks for that session\'s Plan; a plain click opens the session', async () => {
    width = 1000
    const { router } = setup([...busy, row('p', '/r/oad', 'needs_input', { plan_review: true, now: { kind: 'question', label: 'Plan waits for your review' } })])
    fireEvent.click(await screen.findByRole('button', { name: 'Review plan' }))
    expect(useDashboardCanvasStore.getState().request).toEqual({ sessionId: 'p', view: 'plan' })
    expect(router.state.location.pathname).toBe('/')
    // A card that needs nothing opens its session, even in a Git checkout.
    fireEvent.click(screen.getByText('Task c').closest('button')!)
    await waitFor(() => expect(router.state.location.pathname).toBe('/c'))
  })

  it('shows a running command\'s last output from the card\'s menu', async () => {
    width = 1000
    setup(busy)
    fireEvent.contextMenu((await screen.findByText('Task a')).closest('button')!, { clientX: 50, clientY: 50 })
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Show output' }))
    expect(document.querySelector('[data-dashboard-tail]')?.textContent).toBe('test ok')
  })

  it('right-click on a card offers Show output, Open, Stop and Changes; Open leaves for the session', async () => {
    width = 1000
    const { router } = setup(busy)
    fireEvent.contextMenu((await screen.findByText('Task a')).closest('button')!, { clientX: 50, clientY: 50 })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Show output', 'Open', 'Stop', 'Changes'])
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/a'))
  })

  it('opens the same card menu from the keyboard with Shift+F10', async () => {
    width = 1000
    setup(busy)
    fireEvent.keyDown((await screen.findByText('Task a')).closest('button')!, { key: 'F10', shiftKey: true })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Show output', 'Open', 'Stop', 'Changes'])
  })

  it('marks the card whose canvas is open, and Escape closes the canvas', async () => {
    width = 1000
    let closed = 0
    setup(busy, { chat: { sessionId: 'c' }, canvasReady: true, canvasOpen: true, onCloseCanvas: () => { closed += 1 } })
    const card = (await screen.findByText('Task c')).closest('button')!
    expect(document.querySelectorAll('[data-marked]')).toHaveLength(1)
    expect(card.closest('[data-dashboard-card-frame]')!.hasAttribute('data-marked')).toBe(true)
    fireEvent.keyDown(card, { key: 'Escape' })
    expect(closed).toBe(1)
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

  it('shows a finished chat nobody has read as Done, until it is read', async () => {
    width = 1000
    // Finished while the Dashboard was closed: only the recent chats and the unread mark know it.
    useUnreadStore.setState({ ids: ['u'], failed: [] })
    const { client } = setup(busy)
    act(() => { client.setQueryData(recentKey, { pages: [{ data: [row('u', '/r/oad', 'idle')], has_more: false, next_cursor: null }], pageParams: [null] }) })
    expect((await screen.findByText('Task u')).closest('[data-dashboard-card]')!.getAttribute('data-state')).toBe('done')
    act(() => useUnreadStore.setState({ failed: ['u'] }))
    expect(screen.getByRole('img', { name: 'Failed' })).toBeTruthy()
    act(() => useUnreadStore.getState().markRead('u'))
    await waitFor(() => expect(screen.queryByText('Task u')).toBeNull())
  })

  it('drops a chat that just finished as soon as it is read', async () => {
    width = 1000
    const { setActive } = setup(busy)
    await screen.findByText('Task c')
    act(() => {
      useUnreadStore.getState().markUnread('c')
      setActive(busy.slice(0, 2))
    })
    await waitFor(() => expect(document.querySelector('[data-dashboard-card][data-state="done"]')).toBeTruthy())
    act(() => useUnreadStore.getState().markRead('c'))
    await waitFor(() => expect(screen.queryByText('Task c')).toBeNull())
  })

  it('says nothing is running when nothing is', async () => {
    width = 1000
    setup([row('idle', '/r/oad', 'idle')])
    expect(await screen.findByText('Nothing running')).toBeTruthy()
  })

  it('opens a new session from New session when nothing is running', async () => {
    width = 1000
    const { router } = setup([])
    fireEvent.click(await screen.findByRole('button', { name: 'New session' }))
    await waitFor(() => expect(router.state.location.search).toEqual({ workspace: '/chat' }))
    expect(router.state.location.pathname).toBe('/')
  })

  const plane = () => document.querySelector('[data-dashboard-plane]') as HTMLElement
  const ground = () => document.querySelector('[data-dashboard-ground]') as HTMLElement

  // Their duration alone animated every property, so the diagram trailed the pointer.
  it('animates nothing while it is moved: only a change of the diagram itself glides', async () => {
    width = 1000
    setup(busy)
    await screen.findByText('Task a')
    fireEvent.wheel(ground(), { deltaX: 30, deltaY: 120 })
    for (const el of [ground(), plane()]) {
      expect(el.hasAttribute('data-glide')).toBe(false)
      expect(el.classList.contains('transition-none')).toBe(true)
    }
  })

  it('moves the whole diagram with the wheel and with a drag on empty space, and Fit brings it back', async () => {
    width = 1000
    setup(busy)
    await screen.findByText('Task a')
    fireEvent.wheel(ground(), { deltaX: 30, deltaY: 120 })
    expect(plane().style.transform).toBe('translate(-30px, -120px)')
    fireEvent.pointerDown(ground(), { button: 0, pointerId: 1, clientX: 300, clientY: 300 })
    fireEvent.pointerMove(ground(), { pointerId: 1, clientX: 302, clientY: 301 })
    // Under the threshold: nothing moves yet.
    expect(plane().style.transform).toBe('translate(-30px, -120px)')
    fireEvent.pointerMove(ground(), { pointerId: 1, clientX: 340, clientY: 260 })
    expect(ground().hasAttribute('data-panning')).toBe(true)
    fireEvent.pointerUp(ground(), { pointerId: 1, clientX: 340, clientY: 260 })
    expect(plane().style.transform).toBe('translate(10px, -160px)')
    expect(ground().hasAttribute('data-panning')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
    expect(plane().style.transform).toBe('translate(0px, 0px)')
  })

  it('does not move the diagram from a press on a card, and keeps where it was after leaving', async () => {
    width = 1000
    setup(busy)
    const card = (await screen.findByText('Task a')).closest('button')!
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(card, { pointerId: 1, clientX: 200, clientY: 200 })
    fireEvent.pointerUp(card, { pointerId: 1, clientX: 200, clientY: 200 })
    expect(plane().style.transform).toBe('translate(0px, 0px)')
    fireEvent.wheel(ground(), { deltaY: 50 })
    cleanup()
    setup(busy)
    await screen.findByText('Task a')
    expect(plane().style.transform).toBe('translate(0px, -50px)')
  })

  it('rests a diagram smaller than the ground in its centre, and Fit centres it again', async () => {
    width = 1000
    const big = { offsetWidth: sizes.offsetWidth, offsetHeight: sizes.offsetHeight }
    Object.assign(sizes, { offsetWidth: 600, offsetHeight: 400 })
    try {
      setup(busy)
      await screen.findByText('Task a')
      expect(plane().style.transform).toBe('translate(200px, 100px)')
      fireEvent.wheel(ground(), { deltaX: 30, deltaY: 20 })
      expect(plane().style.transform).toBe('translate(170px, 80px)')
      fireEvent.click(screen.getByRole('button', { name: 'Fit' }))
      expect(plane().style.transform).toBe('translate(200px, 100px)')
    } finally {
      Object.assign(sizes, big)
    }
  })
})
