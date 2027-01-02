import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { createElement } from 'react'
import { QueryClient, QueryClientProvider, QueryObserver, onlineManager } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import { setApiBaseUrl } from '@/api/base-url'

const sendDesktopNotification = mock(async () => ({ status: 'sent', message: 'sent' }))
mock.module('@/lib/desktop-notifications', () => ({ sendDesktopNotification }))
const haptic = mock((..._args: unknown[]) => {})
mock.module('@/lib/haptics', () => ({ haptic, outcomeHapticFeedback: () => {} }))
type GlobalCallbacks = { onOpen?: (resume?: { since: string | null }) => void; onEvent?: (type: string, data: unknown) => void }
let globalCallbacks: GlobalCallbacks | null = null
let globalSignals: AbortSignal[] = []
const globalEventStream = mock((...args: unknown[]) => {
  globalCallbacks = args[0] as GlobalCallbacks
  globalSignals.push(args[1] as AbortSignal)
})
mock.module('@/api/global-events', () => ({ globalEventStream }))
const reportSessionSeen = mock((..._args: unknown[]) => {})
let attention = true
mock.module('@/api/client/session-seen', () => ({ reportSessionSeen, pageHasAttention: () => attention }))

import { GLOBAL_RECONNECT_SETTLE_MS, GlobalEventStream, handleGlobalEvent, invalidateGlobalEventQueries, reconcileCurrentSession, resetGlobalNotificationDedupe } from '@/hooks/use-global-event-stream'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { useLspInstallStore } from '@/stores/useLspInstallStore'
import { LSP_NONE, lspRequestOf } from '@/stores/lsp-prompt-state'
import { useUnreadStore } from '@/stores/useUnreadStore'
import { isFreshAutoTitle } from '@/lib/auto-title'
import { runOf } from '@/stores/useAgentStore/run-state'
import { questionCardOf } from '@/stores/useAgentStore/question-state'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { sessionStatus } from '@/components/Sidebar/SessionStatusMark'
import type { SessionResponse } from '@/api/types'

const INITIAL = {
  sessionId: null as string | null,
  sessionTitle: null as string | null,
  _workspace: null as string | null,
  _sessionGeneration: 0,
  streamLink: linkOf(false),
  // Settled by default — most tests exercise the non-racing completion path
  // where the local stream's `done` has already landed before the global
  // `session_turn_completed` notification does.
  sessionRun: runOf(false),
  agentStreams: {} as import('@/stores/useAgentStore').AgentStore['agentStreams'],
}

beforeEach(() => {
  setApiBaseUrl('')
  useAgentStore.setState(INITIAL)
  sendDesktopNotification.mockClear()
  haptic.mockClear()
  resetGlobalNotificationDedupe()
  globalEventStream.mockClear()
  globalCallbacks = null
  globalSignals = []
  useLspInstallStore.setState({ lspPrompt: LSP_NONE })
  useUnreadStore.setState({ ids: [], failed: [] })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

afterEach(cleanup)

it('opens the global stream in the shared frontend runtime', () => {
  const client = new QueryClient()
  render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream)))

  expect(globalEventStream).toHaveBeenCalledTimes(1)
})

describe('resume on visibility / online', () => {
  function mount() {
    const client = new QueryClient()
    render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream)))
    return client
  }

  it('leaves a live desktop connection alone when the window becomes visible again', () => {
    // A localhost SSE socket survives the window being backgrounded on
    // desktop. Reconnecting on every alt-tab tears it down and, via
    // onOpen, refetches every global query for nothing.
    mount()
    globalCallbacks?.onOpen?.()
    expect(globalEventStream).toHaveBeenCalledTimes(1)

    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    window.dispatchEvent(new Event('online'))

    expect(globalEventStream).toHaveBeenCalledTimes(1)
    expect(globalSignals[0]?.aborted).toBe(false)
  })

  it('reconnects immediately on online when a backoff retry is pending', () => {
    type Callbacks = GlobalCallbacks & { onError?: (error: Error) => void }
    mount()
    globalCallbacks?.onOpen?.()
    ;(globalCallbacks as Callbacks | null)?.onError?.(new Error("Failed to fetch"))
    expect(globalEventStream).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new Event('online'))

    expect(globalEventStream).toHaveBeenCalledTimes(2)
    expect(globalSignals[0]?.aborted).toBe(true)
  })

  it('reconnects before the connection has ever opened', () => {
    // Nothing confirmed the socket is alive yet, so a resume is the only
    // way to shortcut a stalled first connect.
    mount()
    window.dispatchEvent(new Event('online'))
    expect(globalEventStream).toHaveBeenCalledTimes(2)
  })

  it('stays off on a server without the feed until the app switches server', () => {
    // An old server answers 404: asking again on every focus only repeats it.
    type Callbacks = GlobalCallbacks & { onError?: (error: Error) => void }
    mount()
    ;(globalCallbacks as Callbacks | null)?.onError?.(new Error('GET /events/stream failed: 404'))

    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    window.dispatchEvent(new Event('online'))
    expect(globalEventStream).toHaveBeenCalledTimes(1)

    setApiBaseUrl('http://other-server:8000')
    expect(globalEventStream).toHaveBeenCalledTimes(2)
  })
})

it('replaces the global stream on a backend switch and ignores old-backend LSP events', async () => {
  const client = new QueryClient()
  render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream)))
  const oldCallbacks = globalCallbacks
  const oldSignal = globalSignals[0]

  setApiBaseUrl('http://127.0.0.1:5001')

  expect(globalEventStream).toHaveBeenCalledTimes(2)
  expect(oldSignal?.aborted).toBe(true)
  oldCallbacks?.onEvent?.('lsp_install_required', {
    component: 'typescript', workspace: '/old-backend', downloads_enabled: true,
    language_server_version: '4.3.3', typescript_version: '5.8.2',
  })
  await waitFor(() => expect(lspRequestOf(useLspInstallStore.getState().lspPrompt)).toBeNull())
})

it('reconciles the active session when the global connection opens', async () => {
  const client = new QueryClient()
  const loadSession = mock(async () => { useAgentStore.setState({ sessionRun: runOf(true) }) })
  const connectStream = mock(() => new AbortController())
  useAgentStore.setState({ sessionId: 'current', loadSession, connectStream })
  render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream)))

  // The first open's resync is deferred to the settle timer.
  const realSetTimeout = globalThis.setTimeout
  const waits: Array<{ callback: () => void; delay: number }> = []
  globalThis.setTimeout = ((callback: () => void, delay?: number) => {
    waits.push({ callback, delay: delay ?? 0 })
    return waits.length as unknown as ReturnType<typeof setTimeout>
  }) as unknown as typeof setTimeout
  try {
    globalCallbacks?.onOpen?.()
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
  const wait = waits.find(({ delay }) => delay === GLOBAL_RECONNECT_SETTLE_MS)
  expect(wait).toBeDefined()
  wait?.callback()
  await waitFor(() => expect(loadSession).toHaveBeenCalledWith('current', null))
  expect(connectStream).toHaveBeenCalledTimes(1)
})

/**
 * The first open of the feed owes a resync, because events may have fallen
 * between the first requests and the feed opening. Reopened from a position
 * the server still has, those events are replayed instead, and nothing needs
 * fetching twice; a first open with no saved position defers its resync to
 * the settle timer, so a cold open does not refetch lists it just fetched.
 */
describe('the first open of the feed', () => {
  function mount() {
    const client = new QueryClient()
    const invalidated: unknown[] = []
    const invalidate = client.invalidateQueries.bind(client)
    client.invalidateQueries = ((filters, options) => {
      invalidated.push(filters?.queryKey)
      return invalidate(filters, options)
    }) as typeof client.invalidateQueries
    const loadSession = mock(async () => {})
    useAgentStore.setState({ sessionId: 'current', loadSession })
    render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream)))
    const refetchedLists = () => invalidated.some((key) => JSON.stringify(key) === JSON.stringify(queryKeys.session.sessions.all()))
    return { loadSession, refetchedLists }
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20))

  it('fetches nothing again when the server replays from the position it was opened at', async () => {
    const { loadSession, refetchedLists } = mount()
    globalCallbacks?.onOpen?.({ since: 'b00t-4' })
    globalCallbacks?.onEvent?.('stream_resume', { replay: 2, resync: false })
    await pause()
    expect(refetchedLists()).toBe(false)
    expect(loadSession).not.toHaveBeenCalled()
  })

  it('refetches when the server cannot replay from that position', async () => {
    const { loadSession, refetchedLists } = mount()
    globalCallbacks?.onOpen?.({ since: 'b00t-4' })
    globalCallbacks?.onEvent?.('stream_resume', { replay: 0, resync: true })
    await waitFor(() => expect(loadSession).toHaveBeenCalledWith('current', null))
    expect(refetchedLists()).toBe(true)
  })

  it('defers the resync to the settle timer when the feed had no position', async () => {
    const realSetTimeout = globalThis.setTimeout
    const waits: Array<{ callback: () => void; delay: number }> = []
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
      waits.push({ callback, delay: delay ?? 0 })
      return waits.length as unknown as ReturnType<typeof setTimeout>
    }) as unknown as typeof setTimeout
    let mounted: ReturnType<typeof mount>
    try {
      mounted = mount()
      globalCallbacks?.onOpen?.({ since: null })
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
    expect(mounted.refetchedLists()).toBe(false)
    expect(mounted.loadSession).not.toHaveBeenCalled()
    const wait = waits.find(({ delay }) => delay === GLOBAL_RECONNECT_SETTLE_MS)
    expect(wait).toBeDefined()
    wait?.callback()
    expect(mounted.refetchedLists()).toBe(true)
    await waitFor(() => expect(mounted.loadSession).toHaveBeenCalledTimes(1))
  })

  it('refetches when the server never says where the feed resumed', async () => {
    const realSetTimeout = globalThis.setTimeout
    const waits: Array<{ callback: () => void; delay: number }> = []
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
      waits.push({ callback, delay: delay ?? 0 })
      return waits.length as unknown as ReturnType<typeof setTimeout>
    }) as unknown as typeof setTimeout
    let mounted: ReturnType<typeof mount>
    try {
      mounted = mount()
      globalCallbacks?.onOpen?.({ since: 'b00t-4' })
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
    expect(mounted.refetchedLists()).toBe(false)
    const wait = waits.find(({ delay }) => delay === GLOBAL_RECONNECT_SETTLE_MS)
    expect(wait).toBeDefined()
    wait?.callback()
    expect(mounted.refetchedLists()).toBe(true)
    await waitFor(() => expect(mounted.loadSession).toHaveBeenCalledTimes(1))
  })
})

/** The health dot follows the global connection instead of a fast poll. */
describe('health follows the global connection', () => {
  type Callbacks = GlobalCallbacks & { onError?: (error: Error) => void; onDone?: () => void }

  /** Mounts the stream plus a live health query; returns its request count. */
  async function mount(healthy: boolean) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let requests = 0
    const observer = new QueryObserver(client, {
      queryKey: queryKeys.health(),
      queryFn: async () => {
        requests += 1
        if (!healthy) throw new Error('down')
        return { status: 'ok', version: 'x', capabilities: [] }
      },
      staleTime: Number.POSITIVE_INFINITY,
    })
    const unsubscribe = observer.subscribe(() => {})
    await waitFor(() => expect(client.getQueryState(queryKeys.health())?.fetchStatus).toBe('idle'))
    render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream)))
    requests = 0
    return { requests: () => requests, unsubscribe }
  }

  it('rechecks health as soon as the connection drops', async () => {
    for (const drop of [(c: Callbacks) => c.onError?.(new Error("Failed to fetch")), (c: Callbacks) => c.onDone?.()]) {
      cleanup()
      const health = await mount(true)
      ;(globalCallbacks as Callbacks).onOpen?.()
      drop(globalCallbacks as Callbacks)
      await waitFor(() => expect(health.requests()).toBe(1))
      health.unsubscribe()
    }
  })

  it('rechecks a failed health check the moment the connection opens', async () => {
    const health = await mount(false)
    ;(globalCallbacks as Callbacks).onOpen?.()
    await waitFor(() => expect(health.requests()).toBe(1))
    health.unsubscribe()
  })

  it('leaves a healthy check alone when the connection opens', async () => {
    const health = await mount(true)
    ;(globalCallbacks as Callbacks).onOpen?.()
    await new Promise((r) => setTimeout(r, 20))
    expect(health.requests()).toBe(0)
    health.unsubscribe()
  })

  // A phone that loses its network keeps a half-open stream that may not
  // fail for minutes, so the dot stayed green. The OS says so at once.
  it('rechecks health the moment the device goes offline', async () => {
    const health = await mount(true)
    ;(globalCallbacks as Callbacks).onOpen?.()
    window.dispatchEvent(new Event('offline'))
    await waitFor(() => expect(health.requests()).toBe(1))
    health.unsubscribe()
    // React Query's online manager heard the event too; it is global.
    onlineManager.setOnline(true)
  })

  // The network coming back is the one moment a failed check (the strip) can
  // be cleared at once; a stream that never dropped has nothing else to do it.
  it('rechecks a failed health check the moment the device comes back online', async () => {
    const health = await mount(false)
    ;(globalCallbacks as Callbacks).onOpen?.()
    // The open itself rechecks a failed check; that one is not under test.
    await waitFor(() => expect(health.requests()).toBe(1))
    window.dispatchEvent(new Event('online'))
    await waitFor(() => expect(health.requests()).toBe(2))
    health.unsubscribe()
  })

  it('leaves a healthy check alone when the device comes back online', async () => {
    const health = await mount(true)
    ;(globalCallbacks as Callbacks).onOpen?.()
    window.dispatchEvent(new Event('online'))
    await new Promise((r) => setTimeout(r, 20))
    expect(health.requests()).toBe(0)
    health.unsubscribe()
  })

  // An app back from the background may hold a stream that died while asleep.
  // The check is one request with no retries (the polled query's retries took
  // four times longer), and a failed check reopens the feed.
  it('rechecks health when the app comes back to the foreground', async () => {
    const client = new QueryClient()
    let healthRequests = 0
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: unknown) => {
      if (String(input).includes('/health/ready')) {
        healthRequests += 1
        throw new Error('hung server')
      }
      throw new Error(`unexpected fetch: ${String(input)}`)
    }) as unknown as typeof fetch
    try {
      render(createElement(QueryClientProvider, { client }, createElement(GlobalEventStream)))
      ;(globalCallbacks as Callbacks).onOpen?.()
      document.dispatchEvent(new Event('visibilitychange'))
      await waitFor(() => expect(client.getQueryState(queryKeys.health())?.status).toBe('error'))
      // One check per return, not the polled query's four attempts.
      expect(healthRequests).toBe(1)
      expect(globalEventStream).toHaveBeenCalledTimes(1)
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

/**
 * A server or proxy that accepts the stream and drops it at once must not turn
 * into a resync loop: every resync refetches every loaded session-list page and
 * the full current session.
 */
describe('a flapping global connection', () => {
  type Callbacks = GlobalCallbacks & { onDone?: () => void }
  // Bun's runner has no jest-style fake timers (see ToastStack.test.tsx).
  let restoreTimers: () => void = () => {}
  let timers: Map<number, { callback: () => void; delay: number }>

  beforeEach(() => {
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    let sequence = 0
    timers = new Map()
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
      const id = ++sequence
      timers.set(id, { callback, delay: delay ?? 0 })
      return id as unknown as ReturnType<typeof setTimeout>
    }) as unknown as typeof setTimeout
    globalThis.clearTimeout = ((id: number) => { timers.delete(id) }) as typeof clearTimeout
    restoreTimers = () => {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
    }
  })

  afterEach(() => restoreTimers())

  /** Runs the pending timer scheduled with the longest delay; returns that delay. */
  function runLongestTimer(): number {
    const [id, timer] = [...timers].sort((a, b) => b[1].delay - a[1].delay)[0]!
    timers.delete(id)
    timer.callback()
    return timer.delay
  }

  function mountWithSession() {
    const loadSession = mock(async () => {})
    useAgentStore.setState({ sessionId: 'current', loadSession })
    render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(GlobalEventStream)))
    return loadSession
  }

  it('keeps backing off while connections open and drop without delivering an event', () => {
    mountWithSession()
    ;(globalCallbacks as Callbacks).onOpen?.()
    ;(globalCallbacks as Callbacks).onDone?.()
    const first = runLongestTimer()
    expect(globalEventStream).toHaveBeenCalledTimes(2)

    ;(globalCallbacks as Callbacks).onOpen?.()
    ;(globalCallbacks as Callbacks).onDone?.()
    const second = runLongestTimer()

    expect(second).toBeGreaterThan(first)
  })

  it('resyncs after a reconnect only once the connection stays up', () => {
    const loadSession = mountWithSession()
    ;(globalCallbacks as Callbacks).onOpen?.()
    // The first open's resync waits for the settle timer.
    expect(loadSession).toHaveBeenCalledTimes(0)
    runLongestTimer()
    expect(loadSession).toHaveBeenCalledTimes(1)

    // Drops, reconnects, and drops again before settling: no resync.
    ;(globalCallbacks as Callbacks).onDone?.()
    runLongestTimer()
    ;(globalCallbacks as Callbacks).onOpen?.()
    ;(globalCallbacks as Callbacks).onDone?.()
    expect(loadSession).toHaveBeenCalledTimes(1)

    // Reconnects and stays up: one resync once it settles.
    runLongestTimer()
    ;(globalCallbacks as Callbacks).onOpen?.()
    expect(loadSession).toHaveBeenCalledTimes(1)
    runLongestTimer()
    expect(loadSession).toHaveBeenCalledTimes(2)
  })
})

describe('handleGlobalEvent', () => {
  it('invalidates sessions and scheduler then restores and streams the current scheduled session', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.infinite(), { pages: [], pageParams: [] })
    client.setQueryData(queryKeys.scheduler.list(), [])
    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({
      sessionId: 'current',
      _workspace: '/workspace',
      _sessionGeneration: 4,
      loadSession,
      connectStream,
    })

    await handleGlobalEvent(client, 'session_turn_started', {
      session_id: 'current', source: 'scheduled_task', task_slug: 'daily', task_name: 'Daily',
      mode: 'coding', workspace: '/workspace', started_at: '2026-07-13T12:00:00Z',
    }, 1, () => 1)

    expect(client.getQueryState(queryKeys.session.sessions.infinite())?.isInvalidated).toBe(true)
    expect(client.getQueryState(queryKeys.scheduler.list())?.isInvalidated).toBe(true)
    expect(loadSession).toHaveBeenCalledWith('current', '/workspace')
    expect(connectStream).toHaveBeenCalledTimes(1)
  })

  it('does not restore or connect after a session-generation change', async () => {
    const client = new QueryClient()
    const loadSession = mock(async () => { useAgentStore.setState({ _sessionGeneration: 2 }) })
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({ sessionId: 'current', _sessionGeneration: 1, loadSession, connectStream })

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'current' }, 1, () => 1)

    expect(connectStream).not.toHaveBeenCalled()
  })

  it('watches the live feed when a turn starts on a session it believes is connected', async () => {
    // The feed can look connected and still deliver nothing; the turn start
    // is the cue to expect updates and to recover if none arrive.
    const client = new QueryClient()
    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())
    const expectStreamActivity = mock(() => {})
    useAgentStore.setState({
      sessionId: 'current',
      _sessionGeneration: 1,
      streamLink: linkOf(true),
      sessionRun: runOf(true),
      loadSession,
      connectStream,
      expectStreamActivity,
    })

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'current' }, 1, () => 1)

    expect(expectStreamActivity).toHaveBeenCalledTimes(1)
    expect(loadSession).not.toHaveBeenCalled()
    expect(connectStream).not.toHaveBeenCalled()
  })

  it('connects stream on session_turn_started when idle without re-querying scheduler for subagents', async () => {
    const client = new QueryClient()
    const loadSession = mock(async () => {})
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({
      sessionId: 'lead-sess',
      _workspace: '/workspace',
      _sessionGeneration: 1,
      streamLink: linkOf(false),
      sessionRun: runOf(false),
      loadSession,
      connectStream,
    })

    await handleGlobalEvent(client, 'session_turn_started', {
      session_id: 'lead-sess',
      source: 'queued_activation',
      from_agent: 'explorer#1',
    }, 1, () => 1)

    expect(loadSession).toHaveBeenCalledWith('lead-sess', '/workspace')
    expect(connectStream).toHaveBeenCalledTimes(1)
    expect(client.getQueryState(queryKeys.scheduler.list())?.isInvalidated).toBeFalsy()
  })

  it('reconciles only the turn tail on session_turn_completed', async () => {
    const client = new QueryClient()
    const reconcileTurnTail = mock(async () => {})
    const loadSession = mock(async () => {})
    // The shared harness beforeEach resets *state*, not actions — restore the
    // real action so the fallback-path tests below still exercise it.
    const realReconcile = useAgentStore.getState().reconcileTurnTail
    useAgentStore.setState({
      sessionId: 'current',
      _workspace: '/workspace',
      reconcileTurnTail,
      loadSession,
    })

    try {
      await handleGlobalEvent(client, 'session_turn_completed', {
        session_id: 'current', status: 'completed',
      }, 1, () => 1)

      // The live stream already delivered this turn; re-downloading the whole
      // page (over a megabyte on an active session) is what this avoids.
      expect(reconcileTurnTail).toHaveBeenCalledWith('current', '/workspace')
      expect(loadSession).not.toHaveBeenCalled()
    } finally {
      useAgentStore.setState({ reconcileTurnTail: realReconcile })
    }
  })

  it('reconciles immediately when session_turn_completed races ahead of the local done event', async () => {
    // session_turn_completed travels over the separate global SSE connection
    // and carries no ordering guarantee against the session's own agent stream —
    // it can be processed before that stream's trailing `done` flushes the live
    // blocks. That no longer needs to be waited out: the reconcile marks those
    // live blocks absorbed, so a later `done` drops them instead of duplicating
    // the turn (proven in useAgentStore.reconcile.test.ts). Reconciling straight
    // away keeps the transcript fresh without a timing window.
    const client = new QueryClient()
    const reconcileTurnTail = mock(async () => {})
    const loadSession = mock(async () => {})
    const realReconcile = useAgentStore.getState().reconcileTurnTail
    useAgentStore.setState({
      sessionId: 'current',
      _workspace: '/workspace',
      sessionRun: runOf(true), // local `done` hasn't landed yet
      reconcileTurnTail,
      loadSession,
    })

    try {
      await handleGlobalEvent(client, 'session_turn_completed', {
        session_id: 'current', status: 'completed',
      }, 1, () => 1)

      expect(reconcileTurnTail).toHaveBeenCalledWith('current', '/workspace')
    } finally {
      useAgentStore.setState({ reconcileTurnTail: realReconcile })
    }
  })

  // ``reconcileTurnTail`` falls back to a full ``loadSession`` when it has no
  // synced baseline, which is the case in these two legacy tests.
  it('invalidates sessions and reloads the current session on session_turn_completed', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.infinite(), { pages: [], pageParams: [] })
    const loadSession = mock(async () => {})
    useAgentStore.setState({
      sessionId: 'current',
      _workspace: '/workspace',
      loadSession,
    })

    await handleGlobalEvent(client, 'session_turn_completed', {
      session_id: 'current',
      status: 'completed',
    }, 1, () => 1)

    expect(client.getQueryState(queryKeys.session.sessions.infinite())?.isInvalidated).toBe(true)
    expect(loadSession).toHaveBeenCalledWith('current', '/workspace')
  })

  it('invalidates sessions and reloads the current session on session_turn_completed (stopped)', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.infinite(), { pages: [], pageParams: [] })
    const loadSession = mock(async () => {})
    useAgentStore.setState({
      sessionId: 'current',
      _workspace: '/workspace',
      loadSession,
    })

    await handleGlobalEvent(client, 'session_turn_completed', {
      session_id: 'current',
      status: 'stopped',
    }, 1, () => 1)

    expect(client.getQueryState(queryKeys.session.sessions.infinite())?.isInvalidated).toBe(true)
    expect(loadSession).toHaveBeenCalledWith('current', '/workspace')
  })

  // A turn ending only flips the row's ``running`` flag. Invalidating instead
  // refetched every loaded page of the infinite session list sequentially, on
  // every single turn.
  it('patches running in place on session_turn_completed without refetching the list', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.infinite(), {
      pages: [{
        data: [{ id: 'current', title: 'T', agent_name: 'lead', created_at: null, updated_at: null, running: true }],
        next_cursor: null,
        has_more: false,
      }],
      pageParams: [null],
    })
    useAgentStore.setState({ sessionId: 'current', _workspace: null, loadSession: mock(async () => {}) })

    await handleGlobalEvent(client, 'session_turn_completed', {
      session_id: 'current', status: 'completed',
    }, 1, () => 1)

    expect(client.getQueryState(queryKeys.session.sessions.infinite())?.isInvalidated).toBe(false)
    const data = client.getQueryData(queryKeys.session.sessions.infinite()) as {
      pages: { data: { running?: boolean }[] }[]
    }
    expect(data.pages[0].data[0].running).toBe(false)
  })

  // Interactive turns vastly outnumber scheduled ones, and a turn that really
  // touched the scheduler already enqueues its own `scheduler` invalidation
  // from the tool_end reducer.
  it('does not invalidate the scheduler list on session_turn_completed', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.scheduler.list(), [])
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })

    await handleGlobalEvent(client, 'session_turn_completed', {
      session_id: 'current', status: 'completed',
    }, 1, () => 1)

    expect(client.getQueryState(queryKeys.scheduler.list())?.isInvalidated).toBe(false)
  })

  // The Automations list shows a run working or waiting (`runs` on each
  // task, computed by the server): a run's turn ending reads it again.
  it('invalidates the scheduler list when an automation run ends its turn', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.scheduler.list(), [])
    client.setQueryData(queryKeys.session.sessions.infinite(), {
      pages: [{
        data: [{ id: 'run-6', title: 'Run 6', agent_name: 'lead', created_at: null, updated_at: null, running: true, workspace: '/w', scheduled_task_name: 'triage' }],
        next_cursor: null,
        has_more: false,
      }],
      pageParams: [null],
    })
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })

    await handleGlobalEvent(client, 'session_turn_completed', {
      session_id: 'run-6', status: 'completed',
    }, 1, () => 1)

    expect(client.getQueryState(queryKeys.scheduler.list())?.isInvalidated).toBe(true)
  })

  it('reconciles the active session on resume and attaches its stream only when REST reports it working', async () => {
    const loadSession = mock(async () => { useAgentStore.setState({ sessionRun: runOf(true) }) })
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({
      sessionId: 'current',
      _workspace: '/workspace',
      _sessionGeneration: 4,
      sessionRun: runOf(false),
      loadSession,
      connectStream,
    })

    await reconcileCurrentSession(2, () => 2)

    expect(loadSession).toHaveBeenCalledWith('current', '/workspace')
    expect(connectStream).toHaveBeenCalledTimes(1)
  })

  // A suspended turn (an open ask_human) has nothing to replay.
  // Re-attaching tore down a healthy stream on every global resync for as long
  // as the question stayed open.
  it('keeps a connected stream when the session only waits on the user', async () => {
    const question = { id: 'q1', sessionId: 'current', toolCallId: 'call-1', questions: [] }
    const loadSession = mock(async () => { useAgentStore.setState({ sessionRun: runOf(true) }) })
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({
      sessionId: 'current',
      _workspace: '/workspace',
      streamLink: linkOf(true),
      questionCard: questionCardOf(question as unknown as import('@/api/question-types').PendingQuestion),
      loadSession,
      connectStream,
    })

    await reconcileCurrentSession(2, () => 2)

    expect(loadSession).toHaveBeenCalledWith('current', '/workspace')
    expect(connectStream).not.toHaveBeenCalled()
  })

  it('attaches the stream of a session waiting on the user when none is connected', async () => {
    const question = { id: 'q1', sessionId: 'current', toolCallId: 'call-1', questions: [] }
    const loadSession = mock(async () => { useAgentStore.setState({ sessionRun: runOf(true) }) })
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({
      sessionId: 'current',
      _workspace: '/workspace',
      streamLink: linkOf(false),
      questionCard: questionCardOf(question as unknown as import('@/api/question-types').PendingQuestion),
      loadSession,
      connectStream,
    })

    await reconcileCurrentSession(2, () => 2)

    expect(connectStream).toHaveBeenCalledTimes(1)
  })

  it('patches the active title and cached session detail without opening a stream', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.detail('current'), { id: 'current', title: 'Old' })
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({ sessionId: 'current', connectStream })

    await handleGlobalEvent(client, 'title_update', { session_id: 'current', title: 'New', updated_at: '2026-07-13T12:00:00Z' }, 1, () => 1)

    expect(useAgentStore.getState().sessionTitle).toBe('New')
    expect(client.getQueryData(queryKeys.session.sessions.detail('current'))).toEqual({ id: 'current', title: 'New' })
    expect(connectStream).not.toHaveBeenCalled()
    // The header and sidebar animate it in because it came from the server.
    expect(isFreshAutoTitle('current', 'New')).toBe(true)
  })

  it('rereads what a session waits for when any session starts or ends a turn', async () => {
    // The session it waits for runs in another workspace: only its turn
    // events say that it started, stopped or finished.
    for (const type of ['session_turn_started', 'session_turn_completed']) {
      const client = new QueryClient()
      client.setQueryData(queryKeys.session.waiting('lead-1'), { items: [] })
      await handleGlobalEvent(client, type, { session_id: 'other-1', workspace: '/r/infra' }, 1, () => 1)
      expect(client.getQueryState(queryKeys.session.waiting('lead-1'))?.isInvalidated).toBe(true)
    }
  })

  it('rereads what a session waits for, and its row, when a background command starts or ends', async () => {
    // No turn starts or ends with it, so nothing else says the row's
    // "working" state or the line under the transcript changed.
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.waiting('lead-1'), { items: [] })
    client.setQueryData(queryKeys.session.sessions.infinite(), { pages: [], pageParams: [] })
    const handled = await handleGlobalEvent(client, 'command_status', { session_id: 'lead-1', running: 1, waited: 1, ended: false }, 1, () => 1)
    expect(handled).toBe(true)
    expect(client.getQueryState(queryKeys.session.waiting('lead-1'))?.isInvalidated).toBe(true)
    expect(client.getQueryState(queryKeys.session.sessions.infinite())?.isInvalidated).toBe(true)
  })

  it('reads the report of a command that ended while the open session is idle', async () => {
    // A command the session did not wait for leaves its report as a row no
    // turn announces.
    const reconcileTurnTail = mock(async () => {})
    const realReconcile = useAgentStore.getState().reconcileTurnTail
    useAgentStore.setState({ sessionId: 'lead-1', _workspace: '/workspace', reconcileTurnTail })
    try {
      const client = new QueryClient()
      await handleGlobalEvent(client, 'command_status', { session_id: 'lead-1', running: 1, waited: 0, ended: false }, 1, () => 1)
      await handleGlobalEvent(client, 'command_status', { session_id: 'other', running: 0, waited: 0, ended: true }, 1, () => 1)
      expect(reconcileTurnTail).not.toHaveBeenCalled()
      await handleGlobalEvent(client, 'command_status', { session_id: 'lead-1', running: 0, waited: 0, ended: true }, 1, () => 1)
      expect(reconcileTurnTail).toHaveBeenCalledWith('lead-1', '/workspace')
    } finally {
      useAgentStore.setState({ reconcileTurnTail: realReconcile })
    }
  })

  it('ignores the retired subagent events: nothing is patched or refetched for them', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.team('lead-1'), { team: [] })
    client.setQueryData(queryKeys.session.sessions.infinite(), { pages: [], pageParams: [null] })
    for (const type of ['subagent_spawned', 'subagent_status']) {
      const handled = await handleGlobalEvent(client, type, {
        lead_session_id: 'lead-1', session_id: 'child-1', handle: 'explorer#1', status: 'working',
      }, 1, () => 1)
      expect(handled).toBe(false)
    }
    expect(client.getQueryState(queryKeys.session.team('lead-1'))?.isInvalidated).toBe(false)
    expect(client.getQueryState(queryKeys.session.sessions.infinite())?.isInvalidated).toBe(false)
  })

  // Membership changes (a session starts, stops, or asks) are not patchable in
  // place, and the active list is one small page.
  it('refetches the active sessions list on every turn and question event', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const events: [string, Record<string, unknown>][] = [
      ['session_turn_started', { session_id: 's1' }],
      ['session_turn_completed', { session_id: 's1', status: 'completed' }],
      ['desktop_notification', {
        notification_id: 'n-active', kind: 'input_needed', session_id: 's1', title: 'Needs input', body: 'Which?',
      }],
    ]
    for (const [type, data] of events) {
      client.setQueryData(queryKeys.session.sessions.active(), { pages: [], pageParams: [null] })
      await handleGlobalEvent(client, type, data, 1, () => 1)
      expect(client.getQueryState(queryKeys.session.sessions.active())?.isInvalidated).toBe(true)
    }
  })

  // An agent in a grouped workspace messages an old session that sits past
  // its repository's loaded rows, but in the app-wide recent list: no
  // refetch happens, so the turn event itself must lift it into the repo.
  it('lifts a session a turn starts in to the top of its repository list', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const row = (id: string) => ({ id, title: id, agent_name: 'code', created_at: null, updated_at: null, workspace: '/repo-b' })
    const page = (data: ReturnType<typeof row>[]) => ({ pages: [{ data, next_cursor: null, has_more: false }], pageParams: [null] })
    const repo = queryKeys.session.sessions.workspace('/repo-b', 'activity')
    client.setQueryData(queryKeys.session.sessions.workspace('__all_coding__', 'activity'), page([row('old')]))
    client.setQueryData(repo, page([row('r1'), row('r2')]))

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'old', workspace: '/repo-b' }, 1, () => 1)

    const data = client.getQueryData(repo) as { pages: { data: { id: string; running?: boolean }[] }[] }
    expect(data.pages[0].data.map((s) => s.id)).toEqual(['old', 'r1', 'r2'])
    expect(data.pages[0].data[0].running).toBe(true)
  })

  it('moves a session below the top of its workspace list to index 0 when a turn starts', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const row = (id: string) => ({ id, title: id, agent_name: 'code', created_at: null, updated_at: null, workspace: '/repo-b' })
    const repo = queryKeys.session.sessions.workspace('/repo-b', 'activity')
    client.setQueryData(repo, { pages: [{ data: [row('r1'), row('r2'), row('r3')], next_cursor: null, has_more: false }], pageParams: [null] })

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'r3', workspace: '/repo-b' }, 1, () => 1)

    const data = client.getQueryData(repo) as { pages: { data: { id: string; running?: boolean }[] }[] }
    expect(data.pages[0].data.map((s) => s.id)).toEqual(['r3', 'r1', 'r2'])
    expect(data.pages[0].data[0].running).toBe(true)
  })

  it('lifts a session cached only as the open session detail to the top of its workspace list', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const row = (id: string) => ({ id, title: id, agent_name: 'code', created_at: null, updated_at: null, workspace: '/repo-b' })
    const repo = queryKeys.session.sessions.workspace('/repo-b', 'activity')
    client.setQueryData(repo, { pages: [{ data: [row('r1'), row('r2')], next_cursor: 'c', has_more: true }], pageParams: [null] })
    client.setQueryData(queryKeys.session.sessions.detail('d'), { ...row('d'), messages: [] })

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'd', workspace: '/repo-b' }, 1, () => 1)

    const data = client.getQueryData(repo) as { pages: { data: { id: string }[] }[] }
    expect(data.pages[0].data.map((s) => s.id)).toEqual(['d', 'r1', 'r2'])
    expect(client.getQueryState(repo)?.isInvalidated).toBe(false)
  })

  // A message queued on a busy or waiting session starts no turn, but the
  // server now sorts that session first.
  it('moves a session a message was queued on to the top, at the server time', async () => {
    const client = new QueryClient()
    const row = (id: string) => ({ id, title: id, agent_name: 'code', created_at: null, updated_at: null, workspace: '/repo-b' })
    const page = (data: ReturnType<typeof row>[]) => ({ pages: [{ data, next_cursor: null, has_more: false }], pageParams: [null] })
    const repo = queryKeys.session.sessions.workspace('/repo-b', 'activity')
    client.setQueryData(queryKeys.session.sessions.workspace('__all_coding__', 'activity'), page([row('x')]))
    client.setQueryData(repo, page([row('r1'), row('r2')]))
    client.setQueryData(queryKeys.session.sessions.active(), page([row('x')]))
    const at = '2026-10-31T09:00:00.000000Z'

    expect(await handleGlobalEvent(client, 'session_activity', { session_id: 'x', last_message_at: at }, 1, () => 1)).toBe(true)

    const data = client.getQueryData(repo) as { pages: { data: { id: string; last_message_at?: string }[] }[] }
    expect(data.pages[0].data.map((s) => s.id)).toEqual(['x', 'r1', 'r2'])
    expect(data.pages[0].data[0].last_message_at).toBe(at)
    expect(client.getQueryState(repo)?.isInvalidated).toBe(false)
    // The Dashboard reads its clock again: the message may be the user's.
    expect(client.getQueryState(queryKeys.session.sessions.active())?.isInvalidated).toBe(true)
  })

  it('refetches session lists when a queued-on session is not cached anywhere', async () => {
    const client = new QueryClient()
    const repo = queryKeys.session.sessions.workspace('/repo-b', 'activity')
    client.setQueryData(repo, { pages: [{ data: [], next_cursor: null, has_more: false }], pageParams: [null] })

    await handleGlobalEvent(client, 'session_activity', { session_id: 'unknown', last_message_at: '2026-10-31T09:00:00Z' }, 1, () => 1)

    expect(client.getQueryState(repo)?.isInvalidated).toBe(true)
  })

  // A tool call's approval card opens and closes while the turn runs.
  it('marks a session waiting on an approval as needing the user, and back', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.all(), {
      pages: [{ data: [{ id: 'approving', running: true }], next_cursor: null }],
      pageParams: [undefined],
    })
    const read = () => (client.getQueryData(queryKeys.session.sessions.all()) as {
      pages: { data: { needs_input?: boolean; running?: boolean; activity?: string }[] }[]
    }).pages[0].data[0]

    expect(await handleGlobalEvent(client, 'session_activity', { session_id: 'approving', activity: 'needs_input' }, 1, () => 1)).toBe(true)
    expect([read().needs_input, read().running]).toEqual([true, true])

    await handleGlobalEvent(client, 'session_activity', { session_id: 'approving', activity: 'working' }, 1, () => 1)
    expect([read().needs_input, read().running]).toEqual([false, true])
  })

  it('ignores a session_activity event without a session id', async () => {
    expect(await handleGlobalEvent(new QueryClient(), 'session_activity', { last_message_at: '2026-10-31T09:00:00Z' }, 1, () => 1)).toBe(false)
  })

  // A tool call started or ended: only the Dashboard's now line changes, in place.
  it('sets what a session does now on the active list, without a refetch', async () => {
    const client = new QueryClient()
    const row = { id: 'busy', title: 'Busy', agent_name: null, created_at: null, updated_at: null, workspace: '/w', activity: 'working' } as SessionResponse
    client.setQueryData(queryKeys.session.sessions.active(), { pages: [{ data: [row], has_more: false, next_cursor: null }], pageParams: [null] })
    const now = { kind: 'tool', label: 'shell bun test' }
    expect(await handleGlobalEvent(client, 'session_activity', { session_id: 'busy', now }, 1, () => 1)).toBe(true)
    const data = client.getQueryData<{ pages: { data: SessionResponse[] }[] }>(queryKeys.session.sessions.active())
    expect(data?.pages[0]?.data[0]?.now).toEqual(now)
    expect(client.getQueryState(queryKeys.session.sessions.active())?.isInvalidated).toBe(false)
  })

  // Read on a phone, another computer or another browser: the server says so.
  it('clears the Done or Failed mark of a session read on another device', async () => {
    useUnreadStore.setState({ ids: ['0192f5a0-b1c2-7d3e-8f40-a1b2c3d4e5f6', 'kept'], failed: ['0192f5a0-b1c2-7d3e-8f40-a1b2c3d4e5f6'] })

    expect(await handleGlobalEvent(new QueryClient(), 'session_seen', { session_id: '0192F5A0B1C27D3E8F40A1B2C3D4E5F6' }, 1, () => 1)).toBe(true)

    expect(useUnreadStore.getState().ids).toEqual(['kept'])
    expect(useUnreadStore.getState().failed).toEqual([])
  })

  it('keeps a session read while the app was away read after the catch-up', async () => {
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const client = new QueryClient()
    await handleGlobalEvent(client, 'stream_resume', { replay: 2 }, 1, () => 1)
    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'away', status: 'completed' }, 1, () => 1)
    await handleGlobalEvent(client, 'session_seen', { session_id: 'away' }, 1, () => 1)

    expect(useUnreadStore.getState().ids).toEqual([])
  })

  it('ignores a session_seen event without a session id', async () => {
    expect(await handleGlobalEvent(new QueryClient(), 'session_seen', {}, 1, () => 1)).toBe(false)
  })

  it('marks a finished session unread when this window is not showing it', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })

    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'done', status: 'completed' }, 1, () => 1)
    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'failed', status: 'error' }, 1, () => 1)

    expect(useUnreadStore.getState().ids).toEqual(['done', 'failed'])
    // The sidebar says Failed for the one whose turn ended in an error.
    expect(useUnreadStore.getState().failed).toEqual(['failed'])
  })

  it('marks the shown session unread only while the window is hidden', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'current', reconcileTurnTail: mock(async () => {}) })

    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'current', status: 'completed' }, 1, () => 1)
    expect(useUnreadStore.getState().ids).toEqual([])

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'current', status: 'completed' }, 1, () => 1)
    expect(useUnreadStore.getState().ids).toEqual(['current'])
  })

  // The kept chat is mounted under these screens, not seen; the last one is
  // another chat still opening, while the store holds the one just left.
  it('marks the kept session unread while the Dashboard, Sessions or another chat is on screen', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'current', reconcileTurnTail: mock(async () => {}) })
    try {
      for (const path of ['/dashboard', '/sessions', '/servers', '/other']) {
        useUnreadStore.setState({ ids: [], failed: [] })
        window.history.replaceState(null, '', path)
        await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'current', status: 'completed' }, 1, () => 1)
        expect(useUnreadStore.getState().ids).toEqual(['current'])
      }
      useUnreadStore.setState({ ids: [], failed: [] })
      window.history.replaceState(null, '', '/current')
      await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'current', status: 'completed' }, 1, () => 1)
      expect(useUnreadStore.getState().ids).toEqual([])
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  // The user's case: the final answer is in, a waited build still runs.
  it('keeps a session that ends its turn waiting on its work running, and marks it Done only after the turn that ends that work', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const key = queryKeys.session.sessions.workspace('/repo', 'activity')
    const row = { id: 'build', title: 'Build', agent_name: 'code', created_at: null, updated_at: null, workspace: '/repo' }
    client.setQueryData(key, { pages: [{ data: [row], next_cursor: null, has_more: false }], pageParams: [null] })
    const cached = () => (client.getQueryData(key) as { pages: { data: SessionResponse[] }[] }).pages[0].data[0]

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'build', activity: 'working' }, 1, () => 1)
    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'build', status: 'completed', activity: 'waiting' }, 1, () => 1)
    expect(sessionStatus(cached(), false)).toBe('running')
    expect(useUnreadStore.getState().ids).toEqual([])

    // An idle compaction meanwhile changes nothing.
    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'build', idle_compaction: true, activity: 'waiting' }, 1, () => 1)
    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'build', status: 'completed', idle_compaction: true, activity: 'waiting' }, 1, () => 1)
    expect(sessionStatus(cached(), false)).toBe('running')
    expect(useUnreadStore.getState().ids).toEqual([])

    // The build's report runs the agent again; that turn ends the work.
    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'build', activity: 'working' }, 1, () => 1)
    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'build', status: 'completed', activity: 'idle' }, 1, () => 1)
    expect(useUnreadStore.getState().ids).toEqual(['build'])
    expect(sessionStatus(cached(), true)).toBe('unread')
  })

  it('keeps an idle session idle through an idle compaction', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const key = queryKeys.session.sessions.workspace('/repo', 'activity')
    const row = { id: 'quiet', title: 'Quiet', agent_name: 'code', created_at: null, updated_at: null, workspace: '/repo', activity: 'idle' as const }
    client.setQueryData(key, { pages: [{ data: [row], next_cursor: null, has_more: false }], pageParams: [null] })
    const cached = () => (client.getQueryData(key) as { pages: { data: SessionResponse[] }[] }).pages[0].data[0]

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'quiet', idle_compaction: true, activity: 'idle' }, 1, () => 1)
    expect(cached().running).toBe(true)
    expect(sessionStatus(cached(), false)).toBe('idle')
  })

  it("moves a row with a background command's start and end", async () => {
    const client = new QueryClient()
    const key = queryKeys.session.sessions.workspace('/repo', 'activity')
    const row = { id: 'cmd', title: 'Cmd', agent_name: 'code', created_at: null, updated_at: null, workspace: '/repo', activity: 'idle' as const }
    client.setQueryData(key, { pages: [{ data: [row], next_cursor: null, has_more: false }], pageParams: [null] })
    const cached = () => (client.getQueryData(key) as { pages: { data: SessionResponse[] }[] }).pages[0].data[0]

    await handleGlobalEvent(client, 'command_status', { session_id: 'cmd', running: 1, waited: 1, ended: false, activity: 'waiting' }, 1, () => 1)
    expect(sessionStatus(cached(), false)).toBe('running')
  })

  it("patches a cached row for a background command instead of refetching every session list", async () => {
    const client = new QueryClient()
    const key = queryKeys.session.sessions.workspace('/repo', 'activity')
    const row = { id: 'cmd', title: 'Cmd', agent_name: 'code', created_at: null, updated_at: null, workspace: '/repo', activity: 'idle' as const }
    client.setQueryData(key, { pages: [{ data: [row], next_cursor: null, has_more: false }], pageParams: [null] })
    client.setQueryData(queryKeys.session.sessions.active(), { pages: [{ data: [], next_cursor: null, has_more: false }], pageParams: [null] })

    await handleGlobalEvent(client, 'command_status', { session_id: 'cmd', running: 1, waited: 1, ended: false, activity: 'waiting' }, 1, () => 1)
    expect(client.getQueryState(key)?.isInvalidated).toBe(false)
    // Waiting on a command can move the session into or out of the active list.
    expect(client.getQueryState(queryKeys.session.sessions.active())?.isInvalidated).toBe(true)
  })

  it('does not mark stopped turns or subagent turns unread', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })

    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'stopped', status: 'stopped' }, 1, () => 1)
    await handleGlobalEvent(client, 'session_turn_completed', {
      session_id: 'child', parent_session_id: 'lead', status: 'completed',
    }, 1, () => 1)

    expect(useUnreadStore.getState().ids).toEqual([])
  })

  it('does not mark an idle compaction turn unread', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })

    await handleGlobalEvent(client, 'session_turn_completed', {
      session_id: 'compacted', status: 'completed', idle_compaction: true,
    }, 1, () => 1)

    expect(useUnreadStore.getState().ids).toEqual([])
  })

  it('does not mark a turn only agents worked in unread, even a failed one', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })

    for (const status of ['completed', 'error']) {
      await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'spawned', status, quiet: true }, 1, () => 1)
    }
    expect(useUnreadStore.getState().ids).toEqual([])
    // The user's own turn in that session reads as new again.
    await handleGlobalEvent(client, 'session_turn_completed', { session_id: 'spawned', status: 'completed' }, 1, () => 1)
    expect(useUnreadStore.getState().ids).toEqual(['spawned'])
  })

  it('invalidates the parent team roster on session_turn_completed with parent_session_id', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.team('lead-parent'), { team: [] })

    await handleGlobalEvent(client, 'session_turn_completed', {
      session_id: 'child-sess',
      parent_session_id: 'lead-parent',
      status: 'completed',
    }, 1, () => 1)

    expect(client.getQueryState(queryKeys.session.team('lead-parent'))?.isInvalidated).toBe(true)
  })

  // The sender's row reads its team from this query when that session (or
  // one of its delegated sessions) is on screen; a follow-up turn must not read "done".
  it('invalidates the parent team roster on session_turn_started with parent_session_id', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    client.setQueryData(queryKeys.session.team('lead-parent'), { team: [] })

    await handleGlobalEvent(client, 'session_turn_started', {
      session_id: 'child-sess',
      parent_session_id: 'lead-parent',
    }, 1, () => 1)

    expect(client.getQueryState(queryKeys.session.team('lead-parent'))?.isInvalidated).toBe(true)
  })

  // Top-level lists never hold an agent: its row in the lead's fold is
  // patched in place, and only the lists holding the lead (whose chip sums
  // up its agents) are read again, not every list.
  it("patches an agent's row in its lead's fold and refreshes only the lists holding the lead", async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const row = (id: string, extra: Partial<SessionResponse> = {}) => ({ id, title: id, agent_name: 'code', workspace: '/repo', created_at: null, updated_at: null, ...extra })
    const page = (rows: unknown[]) => ({ pages: [{ data: rows, has_more: false, next_cursor: null }], pageParams: [null] })
    const leadList = queryKeys.session.sessions.workspace('/repo', 'activity')
    const otherList = queryKeys.session.sessions.workspace('/elsewhere', 'activity')
    const fold = queryKeys.session.sessions.agents('lead-a')
    client.setQueryData(leadList, page([row('lead-a', { agents: { count: 1, running: false } })]))
    client.setQueryData(otherList, page([row('unrelated', { workspace: '/elsewhere' })]))
    client.setQueryData(fold, page([row('agent-a', { parent_session_id: 'lead-a', running: false })]))

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'agent-a', parent_session_id: 'lead-a' }, 1, () => 1)

    const agent = client.getQueryData<{ pages: { data: SessionResponse[] }[] }>(fold)?.pages[0].data[0]
    expect(agent?.running).toBe(true)
    expect(client.getQueryState(leadList)?.isInvalidated).toBe(true)
    expect(client.getQueryState(otherList)?.isInvalidated).toBe(false)
  })

  // A new agent cannot be patched into its lead's fold: the fold reads its
  // agents again, even when no chat store saw the `team` call end (a phone's
  // Sessions page is not mounted while the lead's chat is open).
  it("refreshes the lead's fold when a new agent starts", async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const row = (id: string, extra: Partial<SessionResponse> = {}) => ({ id, title: id, agent_name: 'code', workspace: '/repo', created_at: null, updated_at: null, ...extra })
    const page = (rows: unknown[]) => ({ pages: [{ data: rows, has_more: false, next_cursor: null }], pageParams: [null] })
    const fold = queryKeys.session.sessions.agents('lead-a')
    client.setQueryData(fold, page([row('agent-a', { parent_session_id: 'lead-a' })]))

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'agent-new', parent_session_id: 'lead-a' }, 1, () => 1)

    expect(client.getQueryState(fold)?.isInvalidated).toBe(true)
  })

  // The server sums a lead's chip from its own agents only, so an agent of
  // an agent changes its parent's row, which sits in the top lead's fold.
  it("refreshes the top lead's fold, which holds the parent, when an agent of an agent starts", async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other', loadSession: mock(async () => {}) })
    const row = (id: string, extra: Partial<SessionResponse> = {}) => ({ id, title: id, agent_name: 'code', workspace: '/repo', created_at: null, updated_at: null, ...extra })
    const page = (rows: unknown[]) => ({ pages: [{ data: rows, has_more: false, next_cursor: null }], pageParams: [null] })
    const topList = queryKeys.session.sessions.workspace('/repo', 'activity')
    const topFold = queryKeys.session.sessions.agents('lead-a')
    const middleFold = queryKeys.session.sessions.agents('agent-a')
    client.setQueryData(topList, page([row('lead-a', { agents: { count: 1, running: false } })]))
    client.setQueryData(topFold, page([row('agent-a', { parent_session_id: 'lead-a', agents: { count: 1, running: false } })]))
    client.setQueryData(middleFold, page([row('agent-b', { parent_session_id: 'agent-a', running: false })]))

    await handleGlobalEvent(client, 'session_turn_started', { session_id: 'agent-b', parent_session_id: 'agent-a' }, 1, () => 1)

    expect(client.getQueryData<{ pages: { data: SessionResponse[] }[] }>(middleFold)?.pages[0].data[0].running).toBe(true)
    expect(client.getQueryState(topFold)?.isInvalidated).toBe(true)
    expect(client.getQueryState(topList)?.isInvalidated).toBe(false)
  })

  it('invalidates the workspace queries under every spelling on workspace_files_changed', async () => {
    const client = new QueryClient()
    const keys = [
      queryKeys.coding.files('/abs/proj'),
      queryKeys.coding.status('~/proj'),
      queryKeys.coding.diff('~/proj'),
      queryKeys.coding.history('~/proj', 50),
      queryKeys.coding.files('/other'),
    ]
    for (const key of keys) client.setQueryData(key, {})

    expect(await handleGlobalEvent(client, 'workspace_files_changed', {
      workspace: '/abs/proj', aliases: ['~/proj'], session_ids: ['sess-1'],
      paths: ['src/a.ts'], truncated: false, git: true, rescan: false,
    }, 1, () => 1)).toBe(true)

    const invalidated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated
    expect(keys.slice(0, 4).map(invalidated)).toEqual([true, true, true, true])
    expect(invalidated(queryKeys.coding.files('/other'))).toBe(false)
  })

  it('leaves git history alone for plain file changes', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.coding.history('/abs/proj', 50), {})
    await handleGlobalEvent(client, 'workspace_files_changed', { workspace: '/abs/proj', paths: ['a'], git: false }, 1, () => 1)
    expect(client.getQueryState(queryKeys.coding.history('/abs/proj', 50))?.isInvalidated).toBe(false)
  })

  it('invalidates only the resources named by config_changed', async () => {
    const client = new QueryClient()
    const keys = {
      skills: queryKeys.skillFiles.list(),
      mcp: queryKeys.mcp.list(),
      registry: queryKeys.agentRegistry('/ws'),
      agentSettings: queryKeys.agentSettings(),
      agentFiles: queryKeys.agentProfiles.list('/ws'),
      plugins: queryKeys.plugins(),
      providers: queryKeys.settings.providers(),
      commands: queryKeys.commands.list('/ws'),
    }
    for (const key of Object.values(keys)) client.setQueryData(key, {})
    const invalidated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated ?? false

    expect(await handleGlobalEvent(client, 'config_changed', { resources: ['skills', 'mcp'] }, 1, () => 1)).toBe(true)
    expect([invalidated(keys.skills), invalidated(keys.mcp)]).toEqual([true, true])
    expect([keys.registry, keys.agentSettings, keys.agentFiles, keys.plugins, keys.providers, keys.commands].map(invalidated)).toEqual([false, false, false, false, false, false])

    await handleGlobalEvent(client, 'config_changed', { resources: ['agents', 'plugins'] }, 1, () => 1)
    expect([keys.registry, keys.agentSettings, keys.agentFiles, keys.plugins, keys.providers].map(invalidated)).toEqual([true, true, true, true, true])
    expect(invalidated(keys.commands)).toBe(false)

    expect(await handleGlobalEvent(client, 'config_changed', { resources: ['unknown'] }, 1, () => 1)).toBe(false)
  })

  it('refetches the lists and the open chat when the command line changed a session', async () => {
    const client = new QueryClient()
    const pinned = queryKeys.session.sessions.pinned()
    client.setQueryData(pinned, { pages: [] })
    const reconcileTurnTail = mock(async () => {})
    useAgentStore.setState({ sessionId: 's1', _workspace: '/ws', reconcileTurnTail })
    expect(await handleGlobalEvent(client, 'config_changed', { resources: ['sessions'] }, 1, () => 1)).toBe(true)
    expect(client.getQueryState(pinned)?.isInvalidated).toBe(true)
    expect(reconcileTurnTail).toHaveBeenCalledWith('s1', '/ws')
  })

  it('refreshes MCP servers when one settles', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.mcp.list(), { servers: [] })
    expect(await handleGlobalEvent(client, 'mcp_status_changed', { name: 'slack', state: 'ready' }, 1, () => 1)).toBe(true)
    expect(client.getQueryState(queryKeys.mcp.list())?.isInvalidated).toBe(true)
    expect(await handleGlobalEvent(client, 'mcp_status_changed', { state: 'ready' }, 1, () => 1)).toBe(false)
  })

  it('writes a session_goal into the goal cache and the sidebar rows', async () => {
    const client = new QueryClient()
    const row = { id: 's1', title: 'Fix tests', agent_name: null, created_at: null, updated_at: null }
    client.setQueryData(queryKeys.session.sessions.infinite(), { pages: [{ data: [row], next_cursor: null, has_more: false }], pageParams: [null] })
    const goal = {
      id: 'g1', session_id: 's1', objective: 'tests pass', status: 'active', pause_reason: null, detail: null,
      max_turns: 50, turns_used: 2, tokens_used: 900, active_seconds: 30, rejected_claims: 0,
      created_at: '2026-10-24T00:00:00Z', updated_at: '2026-10-24T00:01:00Z', ended_at: null,
    }

    expect(await handleGlobalEvent(client, 'session_goal', { session_id: 's1', goal }, 1, () => 1)).toBe(true)
    expect(client.getQueryData(queryKeys.goal('s1'))).toEqual({ goal })
    const rows = () => (client.getQueryData(queryKeys.session.sessions.infinite()) as { pages: { data: { goal_status?: string | null }[] }[] }).pages[0].data
    expect(rows()[0].goal_status).toBe('active')

    // An achieved goal is no longer live: the row loses its mark.
    await handleGlobalEvent(client, 'session_goal', { session_id: 's1', goal: { ...goal, status: 'achieved' } }, 1, () => 1)
    expect(rows()[0].goal_status).toBeNull()
    expect(await handleGlobalEvent(client, 'session_goal', { goal }, 1, () => 1)).toBe(false)
  })

  it('refetches every cached goal on a resync, since a dropped feed missed its session_goal events', () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.goal('s1'), { goal: null })
    client.setQueryData(queryKeys.goal('s2'), { goal: null })

    invalidateGlobalEventQueries(client)

    expect(client.getQueryState(queryKeys.goal('s1'))?.isInvalidated).toBe(true)
    expect(client.getQueryState(queryKeys.goal('s2'))?.isInvalidated).toBe(true)
  })

  it('prompts for TypeScript tooling only when backend downloads are enabled', async () => {
    const client = new QueryClient()
    const payload = {
      component: 'typescript', workspace: '/workspace', downloads_enabled: true,
      language_server_version: '4.3.3', typescript_version: '5.8.2',
    }

    expect(await handleGlobalEvent(client, 'lsp_install_required', payload, 1, () => 1)).toBe(true)
    expect(lspRequestOf(useLspInstallStore.getState().lspPrompt)).toEqual({
      workspace: '/workspace', languageServerVersion: '4.3.3', typeScriptVersion: '5.8.2',
    })

    useLspInstallStore.getState().dismiss()
    expect(await handleGlobalEvent(client, 'lsp_install_required', { ...payload, downloads_enabled: false }, 1, () => 1)).toBe(false)
    expect(lspRequestOf(useLspInstallStore.getState().lspPrompt)).toBeNull()
  })

  it('deduplicates replayed desktop notifications by notification_id', async () => {
    const client = new QueryClient()
    const payload = { notification_id: 'notice-1', session_id: 'current', kind: 'assistant_done', title: 'Done', body: 'Task done' }

    await handleGlobalEvent(client, 'desktop_notification', payload, 1, () => 1)
    await handleGlobalEvent(client, 'desktop_notification', payload, 1, () => 1)

    expect(sendDesktopNotification).toHaveBeenCalledTimes(1)
  })

  /**
   * ``input_needed`` is the one notification the user cannot afford to miss —
   * the agent is stopped until they answer — but it is also the one most likely
   * to be redundant, because the card is already on screen. So it is suppressed
   * only when the user is actually looking at the session that asked.
   *
   * ``force`` bypasses the Tauri window-focus check (not the user's
   * notifications setting), which is what lets a question on a *different*
   * session reach a user who is busy in a focused window.
   */
  it('notifies for a question on a session the user is not viewing', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'other-session' })
    const payload = {
      notification_id: 'notice-q1', session_id: 'asking-session', kind: 'input_needed',
      title: 'Input needed', body: 'Which package manager?',
    }

    const handled = await handleGlobalEvent(client, 'desktop_notification', payload, 1, () => 1)

    expect(handled).toBe(true)
    expect(sendDesktopNotification).toHaveBeenCalledTimes(1)
    expect(sendDesktopNotification.mock.calls[0][1]).toEqual({ force: true, sessionOnScreen: false })
  })

  it('leaves the focus check in charge when the asking session is open', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'asking-session' })
    const payload = {
      notification_id: 'notice-q2', session_id: 'asking-session', kind: 'input_needed',
      title: 'Input needed', body: 'Which package manager?',
    }

    await handleGlobalEvent(client, 'desktop_notification', payload, 1, () => 1)

    // Not forced: a focused, visible window suppresses it (the card is right
    // there), while a backgrounded window still gets it.
    expect(sendDesktopNotification.mock.calls[0][1]).toEqual({ force: false, sessionOnScreen: true })
  })

  it('expects the question card on the session on screen, so a missed card is fetched', async () => {
    const client = new QueryClient()
    const expectQuestion = mock(() => {})
    useAgentStore.setState({ sessionId: 'asking-session', expectQuestion })

    await handleGlobalEvent(client, 'desktop_notification', {
      notification_id: 'notice-q6', session_id: 'asking-session', kind: 'input_needed',
      title: 'Plan ready', body: 'Review the plan', metadata: { session_id: 'asking-session', question_id: 'q-9' },
    }, 1, () => 1)
    await handleGlobalEvent(client, 'desktop_notification', {
      notification_id: 'notice-q7', session_id: 'elsewhere', kind: 'input_needed',
      title: 'Plan ready', body: 'Review the plan', metadata: { session_id: 'elsewhere', question_id: 'q-10' },
    }, 1, () => 1)

    expect(expectQuestion.mock.calls).toEqual([['q-9']])
  })

  // The mobile app cannot tell a focused window from the app being open, so it
  // needs to know which completions are for the session already on screen.
  it('tells the notifier whether a finished session is the one on screen', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'shown' })

    await handleGlobalEvent(client, 'desktop_notification', {
      notification_id: 'notice-d1', session_id: 'shown', kind: 'assistant_done', title: 'Done', body: 'Shown',
    }, 1, () => 1)
    await handleGlobalEvent(client, 'desktop_notification', {
      notification_id: 'notice-d2', session_id: 'elsewhere', kind: 'assistant_done', title: 'Done', body: 'Elsewhere',
    }, 1, () => 1)

    expect(sendDesktopNotification.mock.calls.map((call) => call[1])).toEqual([
      { force: false, sessionOnScreen: true },
      { force: false, sessionOnScreen: false },
    ])
  })

  it('reports a notification about the session on screen as seen, so the phone is not told', async () => {
    const client = new QueryClient()
    useAgentStore.setState({ sessionId: 'shown' })
    reportSessionSeen.mockClear()
    attention = true
    await handleGlobalEvent(client, 'desktop_notification', {
      notification_id: 'seen-1', session_id: 'shown', kind: 'assistant_done', title: 'Done', body: 'Shown',
    }, 1, () => 1)
    await handleGlobalEvent(client, 'desktop_notification', {
      notification_id: 'seen-2', session_id: 'elsewhere', kind: 'input_needed', title: 'Needs you', body: 'Which?',
    }, 1, () => 1)
    // Window in the background: the person may not be looking.
    attention = false
    await handleGlobalEvent(client, 'desktop_notification', {
      notification_id: 'seen-3', session_id: 'shown', kind: 'assistant_done', title: 'Done', body: 'Again',
    }, 1, () => 1)
    attention = true
    expect(reportSessionSeen.mock.calls).toEqual([['shown', { now: true }]])
  })

  it('badges the session row so another window sees the stopped session', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.all(), {
      pages: [{ data: [{ id: 'asking-session', running: true }], next_cursor: null }],
      pageParams: [undefined],
    })
    const payload = {
      notification_id: 'notice-q4', session_id: 'asking-session', kind: 'input_needed',
      title: 'Input needed', body: 'Which package manager?',
    }

    await handleGlobalEvent(client, 'desktop_notification', payload, 1, () => 1)

    const row = (client.getQueryData(queryKeys.session.sessions.all()) as {
      pages: { data: { needs_input?: boolean }[] }[]
    }).pages[0].data[0]
    expect(row.needs_input).toBe(true)
  })

  it('deduplicates a replayed question notification', async () => {
    const client = new QueryClient()
    const payload = {
      notification_id: 'notice-q3', session_id: 'asking-session', kind: 'input_needed',
      title: 'Input needed', body: 'Which package manager?',
    }

    await handleGlobalEvent(client, 'desktop_notification', payload, 1, () => 1)
    await handleGlobalEvent(client, 'desktop_notification', payload, 1, () => 1)

    expect(sendDesktopNotification).toHaveBeenCalledTimes(1)
  })

  // On a phone the app is in your hand: a light tap says the agent stopped
  // for you, once per question, and never for a finished turn.
  it('taps once when an agent asks for input', async () => {
    const client = new QueryClient()
    const question = {
      notification_id: 'notice-q5', session_id: 'asking-session', kind: 'input_needed',
      title: 'Input needed', body: 'Which package manager?',
    }

    await handleGlobalEvent(client, 'desktop_notification', question, 1, () => 1)
    await handleGlobalEvent(client, 'desktop_notification', question, 1, () => 1)
    await handleGlobalEvent(client, 'desktop_notification', {
      notification_id: 'notice-d3', session_id: 'asking-session', kind: 'assistant_done', title: 'Done', body: 'Done',
    }, 1, () => 1)

    expect(haptic.mock.calls).toEqual([['tick']])
  })

  it('ignores background task completion notifications', async () => {
    const client = new QueryClient()
    const payload = { notification_id: 'notice-2', session_id: 'current', kind: 'background_done', title: 'Background task completed', body: 'Task done' }

    const handled = await handleGlobalEvent(client, 'desktop_notification', payload, 1, () => 1)

    expect(handled).toBe(false)
    expect(sendDesktopNotification).not.toHaveBeenCalled()
  })
})

describe('a global connection replaced while a session reload is pending', () => {
  function pendingLoad() {
    let finish!: () => void
    const loadSession = mock(() => new Promise<void>((resolve) => {
      finish = () => { useAgentStore.setState({ sessionRun: runOf(true) }); resolve() }
    }))
    return { loadSession, finish: async () => { finish(); await Promise.resolve(); await Promise.resolve() } }
  }

  it('does not attach the session stream from a resync whose connection was replaced', async () => {
    const load = pendingLoad()
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({ sessionId: 'current', loadSession: load.loadSession, connectStream })
    let generation = 1

    const done = reconcileCurrentSession(1, () => generation)
    // A backend switch (or reconnect) started a new global connection.
    generation = 2
    await load.finish()
    await done

    expect(connectStream).not.toHaveBeenCalled()
  })

  it('does not attach the session stream from a turn start whose connection was replaced', async () => {
    const load = pendingLoad()
    const connectStream = mock(() => new AbortController())
    useAgentStore.setState({ sessionId: 'current', loadSession: load.loadSession, connectStream })
    let generation = 1

    const handled = handleGlobalEvent(new QueryClient(), 'session_turn_started', { session_id: 'current' }, 1, () => generation)
    generation = 2
    await load.finish()

    expect(await handled).toBe(false)
    expect(connectStream).not.toHaveBeenCalled()
  })
})
