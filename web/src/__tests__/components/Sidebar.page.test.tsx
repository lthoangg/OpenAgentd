/**
 * Sidebar `page` mode: the phone's Chats screen (the PhoneStack root,
 * redesign 6.1). The same component as the drawer, drawn as a full screen: a
 * top bar (‹ Computers or the server chip, small title, Settings and ✎), a
 * large title naming the computer and a search field that scroll with the
 * list, pull to refresh, swipe actions on chat rows, and Automations and
 * Usage at the list's end. No bottom toolbar, no scrim, no drawer motion,
 * no New session row, no Scheduled section.
 */
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import type React from 'react'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { queryKeys } from '@/queries'
import { APP_EVENTS } from '@/lib/app-events'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useSidebarViewStore } from '@/stores/useSidebarViewStore'
import { useToastStore } from '@/stores/useToastStore'
import { useUIStore } from '@/stores/useUIStore'
import { useUnreadStore } from '@/stores/useUnreadStore'

const navigate = mock(() => {})
let isMobile = true

type TestSession = {
  id: string
  title: string | null
  agent_name: string | null
  created_at: string | null
  updated_at: string | null
  mode?: string
  workspace?: string | null
  running?: boolean
  needs_input?: boolean
  pinned_at?: string | null
  parent_session_id?: string | null
}

const session = (id: string, title: string, extra: Partial<TestSession> = {}): TestSession => ({
  id,
  title,
  agent_name: 'lead',
  created_at: '2026-05-13T00:00:00Z',
  updated_at: '2026-05-13T00:00:00Z',
  mode: 'coding',
  workspace: '/repo/project',
  ...extra,
})

let workspaceSessionsData: TestSession[] = []
let pinnedSessionsData: TestSession[] = []
let activeSessionsData: TestSession[] = []
let activeSessionsPending = false
const deleteSessionMutate = mock(() => {})
const setSessionPinnedMutate = mock(() => {})

mock.module('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'ios', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'ios', isMacOverlay: false }),
}))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => isMobile }))
// Reduced motion makes a swipe snap, so a release reads at its resting place.
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => true }))
const softHaptic = mock(() => undefined)
mock.module('@/lib/haptics', () => ({
  selectionHapticFeedback: () => undefined,
  softHapticFeedback: softHaptic,
  mediumHapticFeedback: () => undefined,
  alignmentHapticFeedback: () => undefined,
  outcomeHapticFeedback: () => undefined,
  haptic: () => undefined,
}))

mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useReducedMotion: () => true,
  useDragControls: () => ({ start: () => {} }),
  m: {
    aside: ({ children, animate, initial, exit, transition, ...props }: React.ComponentProps<'aside'> & { animate?: unknown; initial?: unknown; exit?: unknown; transition?: unknown }) => {
      void initial
      void exit
      return <aside data-animate={JSON.stringify(animate)} data-transition={JSON.stringify(transition)} {...props}>{children}</aside>
    },
    div: ({ children, initial, animate, exit, transition, ...props }: React.ComponentProps<'div'> & { initial?: unknown; animate?: unknown; exit?: unknown; transition?: unknown }) => {
      void initial
      void animate
      void exit
      void transition
      return <div {...props}>{children}</div>
    },
  },
}))

mock.module('@/components/HealthDot', () => ({
  HealthDot: () => <button type="button" aria-label="Connected. Change computer">backend-name</button>,
}))
// The dialogs and the sheet belong to other primitives; keep them plain so
// what is under test is the Sessions screen, not their motion.
mock.module('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: { children: React.ReactNode }) => <div data-dialog-content="">{children}</div>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
}))
mock.module('@/components/ui/bottom-sheet', () => ({
  BottomSheet: ({ open, title, children }: { open: boolean; title?: React.ReactNode; children: React.ReactNode }) => (open ? <div data-bottom-sheet="">{title != null && <p data-sheet-title="">{title}</p>}{children}</div> : null),
}))

mock.module('@/queries/useSessionsQuery', () => ({
  useSessionsQuery: () => ({ data: { pages: [{ data: workspaceSessionsData }] }, isSuccess: true, hasNextPage: false, isFetching: false, refetch: () => {} }),
  useWorkspaceSessionsQuery: () => ({
    data: { pages: [{ data: workspaceSessionsData }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: () => {},
    refetch: () => {},
  }),
  useActiveSessionsQuery: () => ({ data: activeSessionsPending ? undefined : { pages: [{ data: activeSessionsData }] }, isPending: activeSessionsPending }),
  usePinnedSessionsQuery: () => ({ data: { pages: [{ data: pinnedSessionsData }] } }),
  useAllSessionsQuery: () => ({
    data: { pages: [{ data: [] }] },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: () => {},
  }),
  useSetSessionPinnedMutation: () => ({ mutate: setSessionPinnedMutate }),
  useSessionSearchQuery: (query: string) => ({
    data: query ? { pages: [{ data: [session('hit', 'Search hit')], has_more: false }] } : undefined,
    isFetching: false,
  }),
  useDeleteSessionMutation: () => ({ mutate: deleteSessionMutate }),
  useUpdateSessionTitleMutation: () => ({ mutate: () => {}, isPending: false, isError: false }),
}))

const originalFetch = globalThis.fetch

const SCHEDULED_TASK = {
  id: 'weekly', slug: 'weekly', name: 'Weekly report', workspace: '/repo/project', schedule_type: 'every', at_datetime: null, every_seconds: 3600,
  cron_expression: null, timezone: 'UTC', prompt: 'p', session_id: null, max_runs: null, enabled: false,
  status: 'paused', run_count: 0, last_run_at: null, last_error: null, next_fire_at: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}

beforeEach(() => {
  isMobile = true
  workspaceSessionsData = [session('s-1', 'Fix login redirect loop')]
  pinnedSessionsData = []
  activeSessionsData = []
  activeSessionsPending = false
  navigate.mockClear()
  deleteSessionMutate.mockClear()
  setSessionPinnedMutate.mockClear()
  useUnreadStore.setState({ ids: [], failed: [] })
  useSidebarViewStore.setState({ groupBy: 'project', showDetails: true, pinnedCollapsed: false, collapsedGroups: [] })
  useUIStore.setState({ uiOverlay: { kind: 'none' }, overlayRequest: { kind: 'none' } })
  useToastStore.setState({ toasts: [] })
  globalThis.fetch = mock(async (input: unknown) => {
    if (String(input).includes('/api/agent/workspace/tree')) {
      return new Response(JSON.stringify({
        repositories: [{ path: '/repo/project', name: 'project', worktrees: [], group_ids: [] }],
        chat: null,
        groups: [],
      }))
    }
    // One task, so the drawer has its Scheduled section (none: no section).
    if (String(input).includes('/api/scheduler/tasks')) return new Response(JSON.stringify({ tasks: [SCHEDULED_TASK] }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

type SidebarProps = React.ComponentProps<typeof import('@/components/Sidebar').Sidebar>

/** Let the first workspace-tree fetch land; observers hear of it on a timer. */
async function settleWorkspaceTree(queryClient: QueryClient) {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < 20 && queryClient.getQueryState(queryKeys.coding.tree())?.status !== 'success'; i += 1) {
    await act(tick)
  }
  await act(tick)
}

async function renderSidebar(props: SidebarProps = {}) {
  const { Sidebar } = await import('@/components/Sidebar')
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let view!: ReturnType<typeof render>
  await act(async () => {
    view = render(
      <QueryClientProvider client={queryClient}>
        <Sidebar workspace="/repo/project" {...props} />
      </QueryClientProvider>,
    )
    await Promise.resolve()
  })
  await settleWorkspaceTree(queryClient)
  return { view, queryClient }
}

const renderPage = (props: SidebarProps = {}) => renderSidebar({ page: true, mobileOpen: true, ...props })

const pageEl = (container: HTMLElement) => container.querySelector('aside') as HTMLElement
const scrollerEl = (container: HTMLElement) => container.querySelector('[data-sidebar-scroller]') as HTMLElement

type PointerKind = 'pointerDown' | 'pointerMove' | 'pointerUp'
const pointer = (type: PointerKind, el: Element, x: number, t: number) => {
  const event = createEvent[type](el, { pointerType: 'touch', pointerId: 1, clientX: x, clientY: 20 })
  Object.defineProperty(event, 'timeStamp', { value: 1000 + t })
  fireEvent(el, event)
}
/** A slow drag across 150px of a row, past half way of its two 72px actions. */
const swipeOpen = (el: Element) => {
  pointer('pointerDown', el, 300, 0)
  pointer('pointerMove', el, 150, 100)
  pointer('pointerUp', el, 150, 200)
}
const rowOf = (title: string) => screen.getByText(title).closest('[data-session-row]') as HTMLElement
const swipeRowOf = (title: string) => rowOf(title).closest('[data-swipe-row]') as HTMLElement
/** Hold a row until the session sheet opens (the long-press timer is real). */
async function openSessionSheet(title: string): Promise<HTMLElement> {
  fireEvent.pointerDown(screen.getByText(title).closest('button') as HTMLElement, { pointerType: 'touch', clientX: 20, clientY: 20 })
  return waitFor(
    () => {
      const found = document.querySelector('[data-action-sheet]')?.closest('[data-bottom-sheet]')
      if (!found) throw new Error('no session sheet yet')
      return found as HTMLElement
    },
    { timeout: 1500 },
  )
}

describe('Sidebar page mode: the Sessions screen', () => {
  it('fills its parent as a page: large title, no scrim, no drawer, not inert', async () => {
    const { view } = await renderPage()
    const page = pageEl(view.container)

    expect(screen.getByRole('heading', { level: 1 }).className).toContain('text-large-title')
    expect(screen.getByRole('heading', { level: 1 }).className).toContain('font-semibold')
    const classes = page.className.split(/\s+/)
    expect(classes).toEqual(expect.arrayContaining(['flex', 'h-full', 'w-full', 'flex-col']))
    expect(classes).not.toContain('fixed')
    expect(page.hasAttribute('data-sidebar-page')).toBe(true)
    expect(page.hasAttribute('inert')).toBe(false)
    expect(page.hasAttribute('data-edge-drawer')).toBe(false)
    expect(view.container.querySelector('[data-edge-drawer-scrim]')).toBeNull()
    // No drawer motion: nothing is translated off screen, and there is no resize edge.
    expect(page.style.translate).toBe('')
    expect(screen.queryByRole('separator')).toBeNull()
  })

  it('is not inert when Sessions is covered: the stack owns that, the page stays as it is', async () => {
    const { view } = await renderPage({ mobileOpen: false })

    expect(pageEl(view.container).hasAttribute('inert')).toBe(false)
  })

  it('drops the New session row, the Scheduled section and the bottom toolbar; New session floats bottom right', async () => {
    const { view } = await renderPage()

    expect(view.container.querySelector('[data-sidebar-new-session]')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Scheduled' })).toBeNull()
    expect(view.container.querySelector('[data-sidebar-scheduled-scroller]')).toBeNull()
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Theme:/ })).toBeNull()
    // One New chat: the round button over the list's bottom right, not in
    // the bar and not in the scroller (it stays put while the list scrolls).
    const bar = view.container.querySelector('[data-sessions-page-bar]') as HTMLElement
    expect(screen.getAllByRole('button', { name: 'New session' })).toHaveLength(1)
    expect(within(bar).queryByRole('button', { name: 'New session' })).toBeNull()
    const fab = screen.getByRole('button', { name: 'New session' })
    expect(fab.closest('[data-sessions-new-float]')).not.toBeNull()
    expect(scrollerEl(view.container).contains(fab)).toBe(false)
    expect(pageEl(view.container).contains(fab)).toBe(true)
    expect(fab.className).toContain('rounded-full')
  })

  it('keeps Pinned, the workspace tree and the list header with View options', async () => {
    pinnedSessionsData = [session('p-1', 'Release notes', { pinned_at: '2026-05-14T00:00:00Z' })]
    await renderPage()

    expect(screen.getByRole('region', { name: 'Pinned' })).toBeTruthy()
    expect(screen.getByText('Release notes')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Actions for project' })).toBeTruthy()
    expect(screen.getByText('Fix login redirect loop')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Workspaces' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View options' })).toBeTruthy()
    // Search is the bar's icon; the field waits under the title for a pull.
    expect(screen.getAllByRole('button', { name: 'Search sessions' })).toHaveLength(1)
  })

  it('lists a waiting chat once: under Needs you, not again in its workspace, whose heading carries no count', async () => {
    const waiting = session('w-1', 'Asks a question', { needs_input: true, running: true, updated_at: '2026-05-20T00:00:00Z' })
    workspaceSessionsData = [waiting, session('a', 'Older chat', { updated_at: '2026-05-10T00:00:00Z' })]
    activeSessionsData = [waiting]
    const { view } = await renderPage()

    const needsYou = screen.getByRole('region', { name: 'Needs you' })
    expect(within(needsYou).getByText('Asks a question')).toBeTruthy()
    const card = view.container.querySelector('[data-workspace-card]') as HTMLElement
    expect(within(card).queryByText('Asks a question')).toBeNull()
    expect(within(card).getByText('Older chat')).toBeTruthy()
    const heading = screen.getByRole('button', { name: 'Actions for project' })
    expect(heading.querySelector('[data-workspace-status]')).toBeNull()
    // A plain number after the name, as in every other section: no chip, no second word for it.
    expect(within(needsYou).getByRole('heading', { name: 'Needs you 1' })).toBeTruthy()
    expect(needsYou.querySelector('[data-slot="chip"]')).toBeNull()
  })

  it('says "needs you" once: the Dashboard row counts only what works, and the waiting rows sit in a card', async () => {
    const waiting = session('w-1', 'Asks a question', { needs_input: true, updated_at: '2026-05-20T00:00:00Z' })
    const working = session('r-1', 'Refactor auth', { running: true, updated_at: '2026-05-20T00:00:00Z' })
    workspaceSessionsData = [waiting, working]
    activeSessionsData = [waiting, working]
    const { view } = await renderPage()

    const dashboard = view.container.querySelector('[data-sessions-dashboard]') as HTMLElement
    expect(within(dashboard).getByRole('button', { name: 'Dashboard. 1 working' })).toBeTruthy()
    const list = within(screen.getByRole('region', { name: 'Needs you' })).getByRole('list')
    expect(list.className).toContain('rounded-surface')
  })

  it('keeps no selected fill on the chat opened last: Sessions is a page, not a sidebar beside it', async () => {
    workspaceSessionsData = [session('a', 'Older chat', { updated_at: '2026-05-10T00:00:00Z' })]
    await renderPage({ currentSessionId: 'a' })
    expect(document.querySelector('[aria-current="page"]')).toBeNull()
  })

  it('lists a running chat once, under Running, and shows the next latest in its workspace', async () => {
    const running = session('r-1', 'Refactor auth', { running: true, updated_at: '2026-05-20T00:00:00Z' })
    workspaceSessionsData = [running, ...['a', 'b', 'c', 'd'].map((id, index) => session(id, `Session ${id}`, { updated_at: `2026-05-1${9 - index}T00:00:00Z` }))]
    activeSessionsData = [running]
    const { view } = await renderPage()
    const card = view.container.querySelector('[data-workspace-card]') as HTMLElement

    expect(within(card).getAllByText(/^Session [a-d]$/).map((el) => el.textContent)).toEqual(['Session a', 'Session b', 'Session c'])
    expect(within(card).queryByText('Refactor auth')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Running' })).getByText('Refactor auth')).toBeTruthy()
    // Show all counts every chat of the workspace, and lists them all.
    fireEvent.click(screen.getByRole('button', { name: 'Show all 5 sessions in project' }))
    expect(within(card).getByText('Refactor auth')).toBeTruthy()
    expect(within(card).getAllByText(/^Session [a-d]$/)).toHaveLength(4)
  })

  it('hides a workspace whose only chats wait or run, as an empty one', async () => {
    const waiting = session('w-1', 'Asks a question', { needs_input: true })
    workspaceSessionsData = [waiting]
    activeSessionsData = [waiting]
    const { view } = await renderPage()
    const group = view.container.querySelector('[data-sidebar-workspace-group]') as HTMLElement
    expect(group.hasAttribute('data-hide-when-empty')).toBe(true)
    expect(group.querySelector('[data-workspace-empty]')).not.toBeNull()
  })

  it('heads each workspace with its name over its three latest sessions in a card, then Show all N', async () => {
    workspaceSessionsData = ['a', 'b', 'c', 'd', 'e'].map((id, index) =>
      session(id, `Session ${id}`, { updated_at: `2026-05-1${9 - index}T00:00:00Z` }))
    const { view } = await renderPage()
    const group = view.container.querySelector('[data-sidebar-workspace-group]') as HTMLElement

    // No fold on the page: the name is a heading, its rows always show.
    expect(within(group).queryByRole('button', { name: /^(Expand|Collapse) workspace/ })).toBeNull()
    expect(within(group).getByRole('heading', { name: /project/ })).toBeTruthy()
    const card = group.querySelector('[data-workspace-card]') as HTMLElement
    expect(card.className).toContain('bg-(--bg-card)')
    expect(within(card).getAllByText(/^Session [a-e]$/).map((el) => el.textContent)).toEqual(['Session a', 'Session b', 'Session c'])

    fireEvent.click(within(group).getByRole('button', { name: 'Show all 5 sessions in project' }))
    expect(within(card).getAllByText(/^Session [a-e]$/)).toHaveLength(5)
    fireEvent.click(within(group).getByRole('button', { name: 'Show fewer sessions in project' }))
    // The extra rows fold away, then leave.
    await waitFor(() => expect(within(card).getAllByText(/^Session [a-e]$/)).toHaveLength(3))
  })

  it('offers no Show all while a workspace has three sessions or fewer', async () => {
    workspaceSessionsData = [session('a', 'Session a'), session('b', 'Session b')]
    await renderPage()
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })

  it('gives every card one inset: the workspace card lines up with the list end', async () => {
    const { view } = await renderPage()
    const card = view.container.querySelector('[data-workspace-card]') as HTMLElement
    const endCard = view.container.querySelector('[data-sessions-page-end] > div') as HTMLElement
    const inset = (el: HTMLElement) => el.className.split(/\s+/).filter((c) => /^m[xl]-/.test(c))
    expect(inset(card)).toEqual(inset(endCard.parentElement as HTMLElement))
  })

  it('lists worktrees in a sheet with session counts, names in sans', async () => {
    globalThis.fetch = mock(async (input: unknown) => {
      if (String(input).includes('/api/agent/workspace/tree')) {
        return new Response(JSON.stringify({
          repositories: [{ path: '/repo/project', name: 'project', worktrees: [{ path: '/wt/task-a', name: 'task-a', managed: true }], group_ids: [] }],
          chat: null,
          groups: [],
        }))
      }
      return new Response(null, { status: 404 })
    }) as typeof fetch
    await renderPage()
    fireEvent.click(await screen.findByRole('button', { name: '1 worktree' }))
    const sheet = document.querySelector<HTMLElement>('[data-action-sheet]')!
    const row = within(sheet).getByRole('radio', { name: /task-a/ })
    expect(row.textContent).toContain('0 sessions')
    expect(row.innerHTML).not.toContain('font-mono')
    expect(within(sheet).getByRole('button', { name: /Create worktree/ })).toBeTruthy()
  })

  it('names the server in the top bar, with a small title that waits for the large one to scroll away', async () => {
    const { view } = await renderPage()
    const bar = view.container.querySelector('[data-sessions-page-bar]') as HTMLElement

    expect(within(bar).getByRole('button', { name: /Change computer$/ }).textContent).toBe('backend-name')
    expect(bar.hasAttribute('data-title-visible')).toBe(false)
    // The small title echoes the large one: the computer's name.
    const large = screen.getByRole('heading', { level: 1 }).textContent ?? ''
    const small = within(bar).getByText(large, { selector: 'span' })
    expect(small.className).toContain('text-title')
    expect(small.className).toContain('font-semibold')

    const scroller = scrollerEl(view.container)
    scroller.scrollTop = 160
    fireEvent.scroll(scroller)
    expect(bar.hasAttribute('data-title-visible')).toBe(true)

    scroller.scrollTop = 0
    fireEvent.scroll(scroller)
    expect(bar.hasAttribute('data-title-visible')).toBe(false)
  })

  it('goes down to Computers from ‹ Computers, titled by the computer, with whether it answers under it', async () => {
    const onOpenServers = mock(() => {})
    const { view } = await renderPage({ onOpenServers })
    const bar = view.container.querySelector('[data-sessions-page-bar]') as HTMLElement

    // ‹ Computers takes the chip's place.
    expect(within(bar).queryByRole('button', { name: /Change computer$/ })).toBeNull()
    fireEvent.click(within(bar).getByRole('button', { name: 'Back to Computers' }))
    expect(onOpenServers).toHaveBeenCalledTimes(1)

    // In a browser (no app shell status) it is "This server", the Computers screen's name.
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('This server'))
    // Under the title: whether it answers; a tap goes to Computers too.
    const line = view.container.querySelector('[data-sessions-server]') as HTMLElement
    expect(line.closest('[data-sessions-page-header]')).not.toBeNull()
    // The shared words, as the sidebar foot and the server chip say it.
    expect(line.getAttribute('aria-label')).toMatch(/^This server, (Connected|Connecting|Can't reach)\. Show computers$/)
    fireEvent.click(line)
    expect(onOpenServers).toHaveBeenCalledTimes(2)
  })

  it('pushes a fresh draft from ✎, even over an empty draft kept under Sessions', async () => {
    const onNewSession = mock(() => {})
    // No session: the chat under Sessions is an empty draft, where the
    // chat's own handler would do nothing.
    await renderPage({ onNewSession })

    fireEvent.click(screen.getByRole('button', { name: 'New session' }))

    expect(onNewSession).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ to: '/', search: { workspace: '/repo/project' } }))
  })

  it('opens a draft in the current workspace from ✎ when the session has no handler', async () => {
    // A session is on screen, so the draft is a new screen (an empty draft already open stays).
    await renderPage({ currentSessionId: 's-1' })

    fireEvent.click(screen.getByRole('button', { name: 'New session' }))

    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ to: '/', search: { workspace: '/repo/project' } }))
  })
})

describe('Sidebar page mode: search', () => {
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', el: Element, y: number) =>
    fireEvent[type](el, { touches: type === 'touchEnd' ? [] : [{ clientX: 100, clientY: y }] })

  it('opens session search from the bar\'s Search, with a Cancel that comes back', async () => {
    const { view } = await renderPage()
    const bar = view.container.querySelector('[data-sessions-page-bar]') as HTMLElement
    // No field under the title until a pull asks for it.
    expect(view.container.querySelector('[data-sessions-search-field]')).toBeNull()

    fireEvent.click(within(bar).getByRole('button', { name: 'Search sessions' }))

    expect(screen.getByRole('searchbox', { name: 'Search sessions' })).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(scrollerEl(view.container)).toBeNull()
    // The small title takes over while the large one is gone.
    expect(view.container.querySelector('[data-sessions-page-bar]')?.hasAttribute('data-title-visible')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('searchbox', { name: 'Search sessions' })).toBeNull()
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy()
    expect(view.container.querySelector('[data-sessions-page-bar]')?.hasAttribute('data-title-visible')).toBe(false)
  })

  it('closes the search on Android Back before Back leaves Sessions', async () => {
    const { view } = await renderPage()
    const bar = view.container.querySelector('[data-sessions-page-bar]') as HTMLElement
    const { handleBackPress, registerBackHandler } = await import('@/lib/back/back-button')
    const leave = mock(() => {})
    const unregister = registerBackHandler(leave)
    try {
      fireEvent.click(within(bar).getByRole('button', { name: 'Search sessions' }))
      act(() => { handleBackPress(false) })
      expect(screen.queryByRole('searchbox', { name: 'Search sessions' })).toBeNull()
      expect(leave).not.toHaveBeenCalled()
    } finally {
      unregister()
    }
  })

  it('reveals the search field under the title on a short pull, without refreshing', async () => {
    const { view, queryClient } = await renderPage()
    const invalidate = spyOn(queryClient, 'invalidateQueries')
    const scroller = scrollerEl(view.container)

    // 8px of slop, then 60px of finger at half resistance: a 30px pull.
    touch('touchStart', scroller, 100)
    touch('touchMove', scroller, 168)
    touch('touchEnd', scroller, 168)

    const field = view.container.querySelector('[data-sessions-search-field]') as HTMLElement
    expect(field).not.toBeNull()
    expect(field.closest('[data-sessions-page-header]')).not.toBeNull()
    expect(field.className).toContain('bg-(--bg-key)')
    // The phone's control step, like the real field it opens.
    expect(field.className).toContain('h-(--phone-row)')
    expect(invalidate).not.toHaveBeenCalled()

    fireEvent.click(field)
    expect(screen.getByRole('searchbox', { name: 'Search sessions' })).toBeTruthy()
  })

  it('leaves the field hidden on a pull too small to mean it', async () => {
    const { view } = await renderPage()
    const scroller = scrollerEl(view.container)
    touch('touchStart', scroller, 100)
    touch('touchMove', scroller, 120)
    touch('touchEnd', scroller, 120)
    expect(view.container.querySelector('[data-sessions-search-field]')).toBeNull()
  })

  it('has no Cancel in the drawer, which keeps its own Search toggle', async () => {
    await renderSidebar({ mobileOpen: true })

    fireEvent.click(screen.getByRole('button', { name: 'Search sessions' }))

    expect(screen.getByRole('searchbox', { name: 'Search sessions' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  })
})

describe('Sidebar page mode: pull to refresh', () => {
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', el: Element, y: number) =>
    fireEvent[type](el, { touches: type === 'touchEnd' ? [] : [{ clientX: 100, clientY: y }] })

  it('draws the list inside a pull-to-refresh scroller that reloads sessions and the workspace tree', async () => {
    const { view, queryClient } = await renderPage()
    const scroller = scrollerEl(view.container)
    expect(scroller.hasAttribute('data-pull-to-refresh')).toBe(true)
    const invalidate = spyOn(queryClient, 'invalidateQueries')

    touch('touchStart', scroller, 100)
    touch('touchMove', scroller, 300)
    touch('touchEnd', scroller, 300)

    const keys = invalidate.mock.calls.map(([filters]) => (filters as { queryKey: unknown }).queryKey)
    expect(keys).toContainEqual(queryKeys.session.sessions.all())
    expect(keys).toContainEqual(queryKeys.coding.tree())
    // A pull that refreshes passes the field on its way: it shows too.
    expect(view.container.querySelector('[data-sessions-search-field]')).not.toBeNull()
  })

  it('keeps the drawer a plain scroller', async () => {
    const { view } = await renderSidebar({ mobileOpen: true })

    expect(scrollerEl(view.container).hasAttribute('data-pull-to-refresh')).toBe(false)
  })
})

describe('Sidebar page mode: Settings top right, Automations and Usage at the end', () => {
  it('opens Settings from the gear at the top right, after Search', async () => {
    const openSettings = mock(() => {})
    const real = useSettingsStore.getState().openSettings
    useSettingsStore.setState({ openSettings })
    try {
      const { view } = await renderPage()
      const bar = view.container.querySelector('[data-sessions-page-bar]') as HTMLElement
      const names = within(bar).getAllByRole('button').map((button) => button.getAttribute('aria-label'))
      expect(names.slice(-2)).toEqual(['Search sessions', 'Settings'])
      fireEvent.click(within(bar).getByRole('button', { name: 'Settings' }))
      expect(openSettings).toHaveBeenCalledTimes(1)
    } finally {
      useSettingsStore.setState({ openSettings: real })
    }
  })

  it('puts missing folders in one card row above the list end, and keeps them there once unfolded', async () => {
    globalThis.fetch = mock(async (input: unknown) => {
      if (String(input).includes('/api/agent/workspace/tree')) {
        return new Response(JSON.stringify({
          repositories: [
            { path: '/repo/project', name: 'project', worktrees: [], group_ids: [] },
            { path: '/repo/gone', name: 'gone', missing: true, worktrees: [], group_ids: [] },
          ],
          chat: null,
          groups: [],
        }))
      }
      return new Response(null, { status: 404 })
    }) as typeof fetch
    const { view } = await renderPage()
    const fold = await screen.findByRole('button', { name: '1 missing folder' })
    expect(fold.closest('[data-sidebar-missing-folders]')?.querySelector('.rounded-surface')).toBeTruthy()
    const end = view.container.querySelector('[data-sessions-page-end]') as HTMLElement
    expect(fold.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Actions for gone' })).toBeNull()

    fireEvent.click(fold)
    // Inside the fold a missing folder stays even with no chats, so it can be located or removed.
    const group = (await screen.findByRole('button', { name: 'Actions for gone' })).closest('[data-sidebar-workspace-group]')!
    expect(group.hasAttribute('data-hide-when-empty')).toBe(false)
  })

  it('closes the list with Automations and Usage, each with one line', async () => {
    const onOpenScheduler = mock(() => {})
    const { view } = await renderPage({ onOpenScheduler })
    const end = view.container.querySelector('[data-sessions-page-end]') as HTMLElement
    // Last in the scroller, after the projects.
    expect(scrollerEl(view.container).contains(end)).toBe(true)
    expect(end.compareDocumentPosition(screen.getByText('Fix login redirect loop')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    expect(within(end).getByRole('heading', { level: 2 }).textContent).toMatch(/^On /)

    fireEvent.click(within(end).getByRole('button', { name: /^Automations\./ }))
    expect(onOpenScheduler).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().overlayRequest.kind === 'usage').toBe(false)
    fireEvent.click(within(end).getByRole('button', { name: /^Usage\./ }))
    expect(useUIStore.getState().overlayRequest.kind === 'usage').toBe(true)
  })

  it('leads the list with the Dashboard row, which pushes the Dashboard', async () => {
    const { view } = await renderPage()
    const row = view.container.querySelector('[data-sessions-dashboard]') as HTMLElement
    expect(scrollerEl(view.container).contains(row)).toBe(true)
    expect(row.compareDocumentPosition(screen.getByText('Fix login redirect loop')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: /^Dashboard\. / }))
    expect(navigate).toHaveBeenCalledWith({ to: '/dashboard' })
  })

  it('steps aside while searching', async () => {
    const { view } = await renderPage()
    const end = () => view.container.querySelector('[data-sessions-page-end]')
    const fab = () => screen.queryByRole('button', { name: 'New session' })
    expect(end()).not.toBeNull()
    expect(fab()).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Search sessions' }))
    expect(end()).toBeNull()
    // New chat steps aside too, so it never rides up on the keyboard.
    expect(fab()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(end()).not.toBeNull()
  })

  it('opens Automations the way the drawer\'s section does when the caller gives no handler', async () => {
    const opened = mock(() => {})
    window.addEventListener(APP_EVENTS.openScheduler, opened)
    useUIStore.getState().focusScheduledTask('stale-task')
    try {
      await renderPage()

      fireEvent.click(screen.getByRole('button', { name: /^Automations\./ }))

      expect(opened).toHaveBeenCalledTimes(1)
      // No task is picked: the list opens, not a leftover detail.
      expect(useUIStore.getState().scheduledTaskFocus).toBeNull()
    } finally {
      window.removeEventListener(APP_EVENTS.openScheduler, opened)
    }
  })
})

describe('Sidebar page mode: swipe actions', () => {
  const actionsOf = (swipeRow: HTMLElement) =>
    Array.from((swipeRow.firstElementChild as HTMLElement).querySelectorAll('button'))

  it('wraps a session row in a SwipeRow with Pin, then Delete at the edge', async () => {
    await renderPage()

    const swipeRow = swipeRowOf('Fix login redirect loop')
    expect(swipeRow).toBeTruthy()
    const actions = actionsOf(swipeRow)
    expect(actions.map((button) => button.textContent)).toEqual(['Pin', 'Delete'])
    // Neutral for Pin, destructive for Delete: only Delete is loud.
    expect(actions[0].className).toContain('bg-(--bg-key)')
    expect(actions[1].className).toContain('bg-(--color-error)')
  })

  it('offers Unpin on a pinned session', async () => {
    pinnedSessionsData = [session('p-1', 'Release notes', { pinned_at: '2026-05-14T00:00:00Z' })]
    workspaceSessionsData = []
    await renderPage()

    expect(actionsOf(swipeRowOf('Release notes')).map((button) => button.textContent)).toEqual(['Unpin', 'Delete'])
    // Under Pinned the row needs no pin mark of its own.
    expect(swipeRowOf('Release notes').querySelector('[data-pin-mark]')).toBeNull()
  })

  it('pins through the same handler as the row menu', async () => {
    await renderPage()
    const swipeRow = swipeRowOf('Fix login redirect loop')
    swipeOpen(rowOf('Fix login redirect loop'))

    fireEvent.click(within(swipeRow).getByRole('button', { name: 'Pin' }))

    expect(setSessionPinnedMutate).toHaveBeenCalledTimes(1)
    expect((setSessionPinnedMutate.mock.calls[0] as unknown as [{ id: string; pinned: boolean }])[0]).toEqual({ id: 's-1', pinned: true })
  })

  it('deletes from the swipe action with no dialog, leaving a toast with Undo', async () => {
    useToastStore.setState({ toasts: [] })
    await renderPage()
    const swipeRow = swipeRowOf('Fix login redirect loop')
    swipeOpen(rowOf('Fix login redirect loop'))

    fireEvent.click(within(swipeRow).getByRole('button', { name: 'Delete' }))

    expect(screen.queryByText('Delete this session?')).toBeNull()
    expect(deleteSessionMutate).toHaveBeenCalledTimes(1)
    const toast = useToastStore.getState().toasts.find((t) => t.title === 'Session deleted')
    expect(toast?.action?.label).toBe('Undo')
  })

  it('deletes on a full swipe, as tapping Delete does: no dialog, a toast with Undo', async () => {
    useToastStore.setState({ toasts: [] })
    await renderPage()
    const row = rowOf('Fix login redirect loop')
    pointer('pointerDown', row, 380, 0)
    pointer('pointerMove', row, 60, 100)
    pointer('pointerUp', row, 60, 200)

    expect(screen.queryByText('Delete this session?')).toBeNull()
    expect(deleteSessionMutate).toHaveBeenCalledTimes(1)
    expect(setSessionPinnedMutate).not.toHaveBeenCalled()
    expect(useToastStore.getState().toasts.find((t) => t.title === 'Session deleted')?.action?.label).toBe('Undo')
  })

  it('reveals the actions only while Sessions is the screen on top', async () => {
    const { view } = await renderPage()
    const swipeRow = swipeRowOf('Fix login redirect loop')
    swipeOpen(rowOf('Fix login redirect loop'))
    expect(within(swipeRow).getByRole('button', { name: 'Pin' })).toBeTruthy()

    // A chat is pushed over Sessions: nothing stays revealed or can be swiped.
    cleanup()
    await renderPage({ mobileOpen: false })
    // Rows keep their shape while the chat slides over them.
    expect((screen.getByText('Fix login redirect loop').closest('button') as HTMLElement).className).toContain('[-webkit-touch-callout:none]')
    const covered = swipeRowOf('Fix login redirect loop')
    swipeOpen(rowOf('Fix login redirect loop'))
    expect(within(covered).queryByRole('button', { name: 'Pin' })).toBeNull()
    expect(view.container).toBeTruthy()
  })

  it('wraps a delegated session in the swipe like any other, with Pin and Delete', async () => {
    workspaceSessionsData = [
      session('child', 'explorer#1', { parent_session_id: 's-1', agent_name: 'explorer#1', running: true }),
      session('s-1', 'Fix login redirect loop'),
    ]
    await renderPage()

    expect(actionsOf(swipeRowOf('explorer#1')).map((button) => button.textContent)).toEqual(['Pin', 'Delete'])
    expect(swipeRowOf('Fix login redirect loop')).toBeTruthy()
  })

  it('keeps long-press actions on so a held row opens the session sheet', async () => {
    await renderPage()

    const title = screen.getByText('Fix login redirect loop').closest('button') as HTMLElement
    // A held row opens the sheet in a phone browser too, so the row stops the
    // system callout, and the inline Pin and More are not drawn.
    expect(title.className).toContain('[-webkit-touch-callout:none]')
    const inlineActions = screen.getByRole('button', { name: 'More actions for Fix login redirect loop' }).parentElement as HTMLElement
    expect(inlineActions.className.split(/\s+/)).toContain('hidden')
    expect(inlineActions.className).not.toContain('group-hover/row:flex')
  })

  it('opens the session sheet from a held row', async () => {
    await renderPage()
    const title = screen.getByText('Fix login redirect loop').closest('button') as HTMLElement

    fireEvent.pointerDown(title, { pointerType: 'touch', clientX: 20, clientY: 20 })

    const sheet = await waitFor(
      () => {
        const found = document.querySelector('[data-action-sheet]')?.closest('[data-bottom-sheet]')
        if (!found) throw new Error('no session sheet yet')
        return found as HTMLElement
      },
      { timeout: 1500 },
    )
    expect(within(sheet).getByRole('button', { name: 'Delete session' })).toBeTruthy()
  })
})
describe('Sidebar page mode: first load', () => {
  it('holds every section behind the placeholder until all have loaded, then shows them together', async () => {
    const waiting = session('w-1', 'Approve the plan', { needs_input: true })
    activeSessionsData = [waiting]
    pinnedSessionsData = [session('p-1', 'Release notes', { pinned_at: '2026-05-14T00:00:00Z' })]
    activeSessionsPending = true
    const { view, queryClient } = await renderPage()

    // The tree is in, Needs you is not: the page shows neither, nor the list.
    const placeholder = screen.getByRole('status', { name: 'Loading workspaces' })
    expect(placeholder.hasAttribute('data-hold')).toBe(true)
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull()
    // The header keeps its place, unseen, so the list does not move when it shows.
    const listHeader = view.container.querySelector('[data-list-header]') as HTMLElement
    expect(listHeader.className).toContain('invisible')
    // The placeholder sits under the page's header, above where the sections
    // come, and the tree is not laid out: when the sections arrive nothing on
    // screen moves down (a shown tree's box would, by their height).
    const tree = view.container.querySelector('[data-sidebar-tree]') as HTMLElement
    expect(tree.contains(placeholder)).toBe(false)
    expect(placeholder.compareDocumentPosition(listHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(tree.className).toContain('hidden')
    expect(tree.hasAttribute('data-settling')).toBe(true)

    activeSessionsPending = false
    const { Sidebar } = await import('@/components/Sidebar')
    await act(async () => {
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <Sidebar workspace="/repo/project" page mobileOpen />
        </QueryClientProvider>,
      )
    })
    expect(screen.getByRole('region', { name: 'Needs you' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Pinned' })).toBeTruthy()
    expect((view.container.querySelector('[data-list-header]') as HTMLElement).className).not.toContain('invisible')
    expect(screen.getByRole('heading', { name: 'Workspaces' })).toBeTruthy()
    expect(tree.className).not.toContain('hidden')
    expect(tree.hasAttribute('data-settling')).toBe(false)
    expect(placeholder.hasAttribute('data-hold')).toBe(false)
  })

  it('never holds the drawer', async () => {
    activeSessionsPending = true
    const { view } = await renderSidebar({ mobileOpen: true })
    expect(view.container.querySelector('[data-sidebar-tree]')?.hasAttribute('data-settling')).toBe(false)
  })
})

describe('Sidebar page mode: first run', () => {
  it('says one muted line, with no Start a session button, no Workspaces header and no View options', async () => {
    workspaceSessionsData = []
    await renderPage()
    expect(screen.getByText('No sessions yet. Tap New session to start one.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start a session' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Workspaces' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'View options' })).toBeNull()
    // The floating button is the way in.
    expect(screen.getByRole('button', { name: 'New session' })).toBeTruthy()
  })

  it('shows the Workspaces header and View options once a session exists', async () => {
    await renderPage()
    expect(screen.getByRole('heading', { name: 'Workspaces' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View options' })).toBeTruthy()
    expect(screen.queryByText(/^No sessions yet/)).toBeNull()
  })
})

describe('Sidebar page mode: section order', () => {
  const waiting = () => session('w-1', 'Approve the plan', { needs_input: true })
  const pin = () => session('p-1', 'Release notes', { pinned_at: '2026-05-14T00:00:00Z' })
  /** ``first`` comes before ``second`` in the document. */
  const before = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('puts Needs you first, then Pinned, then the workspaces', async () => {
    activeSessionsData = [waiting()]
    pinnedSessionsData = [pin()]
    const { view } = await renderPage()

    const header = view.container.querySelector('[data-sessions-page-header]') as HTMLElement
    const needsYou = screen.getByRole('region', { name: 'Needs you' })
    const pinned = screen.getByRole('region', { name: 'Pinned' })
    const workspaces = screen.getByRole('heading', { name: 'Workspaces' })

    // Under the large title and search field, above everything else.
    expect(before(header, needsYou)).toBe(true)
    expect(before(needsYou, pinned)).toBe(true)
    expect(before(pinned, workspaces)).toBe(true)
  })

  it('keeps the sidebar\'s order: Needs you, then Pinned', async () => {
    activeSessionsData = [waiting()]
    pinnedSessionsData = [pin()]
    await renderSidebar({ mobileOpen: true })

    const needsYou = screen.getByRole('region', { name: 'Needs you' })
    const pinned = screen.getByRole('region', { name: 'Pinned' })
    expect(before(needsYou, pinned)).toBe(true)
    expect(before(pinned, screen.getByRole('heading', { name: 'Workspaces' }))).toBe(true)
  })

  it('lists the waiting sessions once in Status grouping, as the sidebar does', async () => {
    activeSessionsData = [waiting()]
    useSidebarViewStore.setState({ groupBy: 'status' })
    await renderPage()

    // The group of the flat list itself, not a second section above it.
    expect(screen.getAllByRole('region', { name: 'Needs you' })).toHaveLength(1)
    expect(screen.getAllByText('Approve the plan')).toHaveLength(1)
  })

  // J2: the phone opens on "what needs me, what is running" before anything else.
  const working = () => session('r-1', 'Refactor auth middleware', { running: true })

  it('puts Running right under Needs you on the page', async () => {
    activeSessionsData = [waiting(), working()]
    pinnedSessionsData = [pin()]
    await renderPage()

    const needsYou = screen.getByRole('region', { name: 'Needs you' })
    const running = screen.getByRole('region', { name: 'Running' })
    expect(within(running).getByText('Refactor auth middleware')).toBeTruthy()
    expect(before(needsYou, running)).toBe(true)
    expect(before(running, screen.getByRole('region', { name: 'Pinned' }))).toBe(true)
  })

  it('shows no Running section when nothing runs', async () => {
    activeSessionsData = [waiting()]
    await renderPage()
    expect(screen.queryByRole('region', { name: 'Running' })).toBeNull()
  })

  it('lists running sessions once in Status grouping', async () => {
    activeSessionsData = [working()]
    useSidebarViewStore.setState({ groupBy: 'status' })
    await renderPage()
    expect(screen.getAllByText('Refactor auth middleware')).toHaveLength(1)
  })
})

describe('Sidebar page mode: deleting the session kept under Sessions', () => {
  // ``currentSessionId`` is the chat the user popped back from. It is not on
  // screen, so deleting it must not open a fallback (a chat over Sessions).
  const keptChat = () => {
    workspaceSessionsData = [session('s-1', 'Fix login redirect loop'), session('s-2', 'Profile file listing')]
  }

  it('does not navigate when the swipe action deletes it', async () => {
    keptChat()
    await renderPage({ currentSessionId: 's-1' })
    const swipeRow = swipeRowOf('Fix login redirect loop')
    swipeOpen(rowOf('Fix login redirect loop'))

    fireEvent.click(within(swipeRow).getByRole('button', { name: 'Delete' }))

    expect(deleteSessionMutate).toHaveBeenCalledTimes(1)
    expect((deleteSessionMutate.mock.calls[0] as unknown as [{ id: string }])[0].id).toBe('s-1')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('does not navigate when the long-press menu deletes it', async () => {
    keptChat()
    await renderPage({ currentSessionId: 's-1' })

    const sheet = await openSessionSheet('Fix login redirect loop')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Delete session' }))

    expect(deleteSessionMutate).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('does not go back to it on Undo either', async () => {
    keptChat()
    await renderPage({ currentSessionId: 's-1' })
    const swipeRow = swipeRowOf('Fix login redirect loop')
    swipeOpen(rowOf('Fix login redirect loop'))
    fireEvent.click(within(swipeRow).getByRole('button', { name: 'Delete' }))

    const undo = useToastStore.getState().toasts.find((toast) => toast.action?.label === 'Undo')
    expect(undo).toBeTruthy()
    act(() => undo?.action?.onAction())

    expect(navigate).not.toHaveBeenCalled()
  })

  it('still leaves for another session when the drawer deletes the open one', async () => {
    keptChat()
    await renderSidebar({ mobileOpen: true, currentSessionId: 's-1' })

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Fix login redirect loop' }))
    fireEvent.click(within(document.querySelector('[data-action-sheet]')!.closest('[data-bottom-sheet]') as HTMLElement).getByRole('button', { name: 'Delete session' }))

    expect(navigate).toHaveBeenCalledWith({ to: '/$sessionId', params: { sessionId: 's-2' }, replace: true })
  })

  it('applySessionDelete keeps the screen with `stay`, and opens the fallback without it', async () => {
    const { applySessionDelete } = await import('@/components/Sidebar/sessions')
    const target = session('s-1', 'Open one') as never
    const others = [target, session('s-2', 'Other')] as never[]
    const stayNav = mock(() => {})
    const mutate = mock(() => {})

    applySessionDelete({ deleteTarget: target, currentSessionId: 's-1', workspaceSessions: others, stay: true, mutateDelete: mutate, navigate: stayNav })
    expect(mutate).toHaveBeenCalledWith('s-1')
    expect(stayNav).not.toHaveBeenCalled()

    applySessionDelete({ deleteTarget: target, currentSessionId: 's-1', workspaceSessions: others, mutateDelete: mutate, navigate: stayNav })
    expect(stayNav).toHaveBeenCalledWith({ to: '/$sessionId', params: { sessionId: 's-2' }, replace: true })
  })
})

describe('Sidebar page mode: ✎ and its hold sheet', () => {
  // jsdom lays nothing out: place the slide targets as the phone would.
  // ✎ at the bottom right, its menu rows stacked above it, the pill's four
  // 40px buttons along the bottom left.
  const realRect = HTMLElement.prototype.getBoundingClientRect
  const box = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect
  beforeEach(() => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const id = this.dataset.slideId
      if (id === 'new') return box(300, 600, 52, 52)
      return realRect.call(this)
    }
    workspaceSessionsData = [
      session('s-1', 'Fix login redirect loop'),
      session('s-web', 'Web work', { workspace: '/repo/web', updated_at: '2026-05-14T00:00:00Z' }),
      session('s-api', 'Api work', { workspace: '/repo/api', updated_at: '2026-05-12T00:00:00Z' }),
    ]
    globalThis.fetch = mock(async (input: unknown) => {
      if (String(input).includes('/api/agent/workspace/tree')) {
        return new Response(JSON.stringify({
          repositories: ['/repo/project', '/repo/api', '/repo/web'].map((path) => ({
            path, name: path.split('/').pop(), worktrees: [], group_ids: [],
          })),
          chat: { path: '/home/me', name: 'Chat' },
          groups: [],
        }))
      }
      return new Response(null, { status: 404 })
    }) as typeof fetch
  })
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = realRect
  })

  const at = (x: number, y: number) => ({ pointerType: 'touch', pointerId: 7, clientX: x, clientY: y })
  const newButton = () => document.querySelector('[data-sessions-new]') as HTMLElement
  const sheet = () => document.querySelector('[data-action-sheet]') as HTMLElement | null
  const draftsIn = () => navigate.mock.calls.map((call) => ((call as unknown[])[0] as { search?: { workspace?: string } }).search?.workspace)
  async function holdNew() {
    fireEvent.pointerDown(newButton(), at(320, 620))
    await waitFor(() => { if (!sheet()) throw new Error('no sheet yet') }, { timeout: 1500 })
    fireEvent.pointerUp(newButton(), at(320, 620))
  }
  /** A finger tap on a sheet row: its own press, then the click. */
  const tap = (element: HTMLElement) => {
    fireEvent.pointerDown(element, { pointerType: 'touch', pointerId: 2 })
    fireEvent.click(element)
  }
  const rowLabels = () => [...(sheet() as HTMLElement).querySelectorAll('[data-action-sheet-item]')].map((row) => row.textContent)

  it('holds ✎ to open "New session in…": Session, the recent projects and the current one last, with no Cancel', async () => {
    await renderPage()
    await holdNew()

    expect((sheet() as HTMLElement).closest('[data-bottom-sheet]')?.querySelector('[data-sheet-title]')?.textContent).toBe('New session in…')
    expect(rowLabels()).toEqual(['Chat', 'api', 'web', 'projectcurrent'])
    expect(within(sheet() as HTMLElement).queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(newButton().getAttribute('aria-expanded')).toBe('true')
    // The release that ended the hold started nothing.
    expect(navigate).not.toHaveBeenCalled()
  })

  it('presses ✎ in under the finger and lets it spring back when the hold opens the sheet', async () => {
    await renderPage()
    fireEvent.pointerDown(newButton(), at(320, 620))
    expect(newButton().hasAttribute('data-pressed')).toBe(true)
    await waitFor(() => { if (!sheet()) throw new Error('no sheet yet') }, { timeout: 1500 })
    expect(newButton().hasAttribute('data-pressed')).toBe(false)
    fireEvent.pointerUp(newButton(), at(320, 620))
  })

  it('opens a draft in the workspace tapped in the sheet', async () => {
    await renderPage()
    await holdNew()

    tap(within(sheet() as HTMLElement).getByText('web'))
    expect(draftsIn()).toEqual(['/repo/web'])
  })

  it('keeps the sheet up through the click its hold\'s release raises', async () => {
    await renderPage()
    await holdNew()

    // No press of its own: the release's echo, landing on the last row.
    const rows = (sheet() as HTMLElement).querySelectorAll<HTMLElement>('[data-action-sheet-item]')
    fireEvent.click(rows[rows.length - 1])
    expect(newButton().getAttribute('aria-expanded')).toBe('true')
    expect(draftsIn()).toEqual([])
  })

  it('starts one draft in the current workspace on a short touch tap of ✎', async () => {
    await renderPage()

    fireEvent.pointerDown(newButton(), at(320, 620))
    fireEvent.pointerUp(newButton(), at(320, 620))
    // The click the tap raises after the release must not start a second.
    fireEvent.click(newButton())

    expect(draftsIn()).toEqual(['/repo/project'])
    expect(sheet()).toBeNull()
  })
})

describe('Sidebar without page mode', () => {
  it('stays the drawer: scrim, New session row, footer icons, no toolbar and no large title', async () => {
    const { view } = await renderSidebar({ mobileOpen: true })

    expect(view.container.querySelector('[data-edge-drawer-scrim="sidebar"]')).toBeTruthy()
    expect(pageEl(view.container).getAttribute('data-edge-drawer')).toBe('sidebar')
    expect(pageEl(view.container).hasAttribute('data-sidebar-page')).toBe(false)
    expect(view.container.querySelector('[data-sidebar-new-session]')).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(view.container.querySelector('[data-sessions-page-toolbar]')).toBeNull()
    expect(view.container.querySelector('[data-sessions-page-bar]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Automations' })).toBeNull()
    // The sidebar has no Scheduled section (Automations is a canvas tab).
    expect(view.container.querySelector('section[aria-label="Scheduled"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Settings' }).textContent).toBe('')
    // The theme lives in Settings → General, as on the phone's page.
    expect(screen.queryByRole('button', { name: /^Theme:/ })).toBeNull()
    expect(view.container.querySelector('[data-sidebar-foot="drawer"]')).toBeTruthy()
    expect(view.container.querySelector('[data-swipe-row]')).toBeNull()
  })

  it('is not a page on a desktop window either', async () => {
    isMobile = false
    const { view } = await renderSidebar()

    expect(view.container.querySelector('[data-sidebar-page]')).toBeNull()
    expect(view.container.querySelector('[data-swipe-row]')).toBeNull()
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
  })
})
