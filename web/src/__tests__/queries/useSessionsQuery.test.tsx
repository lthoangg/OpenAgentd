import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, renderHook, waitFor } from '@testing-library/react'
import { focusManager, QueryClient } from '@tanstack/react-query'
import { setApiBaseUrl } from '@/api/base-url'
import {
  useActiveSessionsQuery,
  useAllSessionsQuery,
  useDeleteSessionMutation,
  usePinnedSessionsQuery,
  useSessionSearchQuery,
  useSetSessionPinnedMutation,
  useUpdateSessionTitleMutation,
  useWorkspaceSessionsQuery,
} from '@/queries/useSessionsQuery'
import { queryKeys } from '@/queries/keys'
import { useAgentStore } from '@/stores/useAgentStore'
import { noRetryClient, queryWrapper } from '@/__tests__/helpers/rest/query'

const originalFetch = globalThis.fetch
const realDateNow = Date.now

beforeEach(() => {
  setApiBaseUrl('')
})

afterEach(() => {
  globalThis.fetch = originalFetch
  Date.now = realDateNow
  focusManager.setFocused(undefined)
})

/** A session row as the list endpoints send it. */
const session = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, title: 'T', agent_name: 'lead', created_at: null, updated_at: null, ...extra })

/** An infinite-query cache entry holding one page of `rows`. */
const page = (rows: Array<Record<string, unknown>>) => ({
  pages: [{ data: rows, next_cursor: null, has_more: false }],
  pageParams: [null],
})

/** `fetch` answers every request with one list page of `rows`. */
function listFetch(rows: Array<Record<string, unknown>>) {
  const fetchMock = mock(async (_input: unknown) => new Response(JSON.stringify({ data: rows, next_cursor: null, has_more: false })))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

/** `fetch` holds its answer until the test calls the returned `release`. */
function heldFetch() {
  const held = { release: (_value: Response) => {} }
  const fetchMock = mock((..._args: unknown[]) => new Promise<Response>((resolve) => { held.release = resolve }))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return { fetchMock, release: (value: Response) => held.release(value) }
}

const refusingFetch = (status: number) => {
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ detail: 'nope' }), { status })) as unknown as typeof fetch
}

const firstUrl = (fetchMock: { mock: { calls: unknown[][] } }) => new URL(String(fetchMock.mock.calls[0][0]), 'http://x')

/** A client that retries neither queries nor mutations. */
const listClient = () => noRetryClient({ defaultOptions: { mutations: { retry: false } } })
/** A client that does not retry mutations (queries keep their defaults). */
const mutationClient = () => new QueryClient({ defaultOptions: { mutations: { retry: false } } })

describe('useWorkspaceSessionsQuery', () => {
  // The global event stream patches these lists and resyncs after a gap, so
  // a focus refetch only re-read every loaded page of every workspace in
  // the sidebar, one request per page, on each alt-tab.
  it('does not refetch when the window regains focus', async () => {
    const fetchMock = listFetch([session('s1')])
    const wrapper = queryWrapper(noRetryClient())

    const { result } = renderHook(() => useWorkspaceSessionsQuery('/repo'), { wrapper })
    await waitFor(() => expect(result.current.data?.pages[0].data[0].id).toBe('s1'))
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Well past the list's stale time.
    const later = realDateNow() + 60_000
    Date.now = () => later
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('asks for unpinned sessions in activity order and hides pinned rows an older server sends', async () => {
    const fetchMock = listFetch([session('pinned', { title: 'P', pinned_at: '2026-10-01T00:00:00Z' }), session('s1')])
    const client = noRetryClient()

    const { result } = renderHook(() => useWorkspaceSessionsQuery('/repo'), { wrapper: queryWrapper(client) })
    await waitFor(() => expect(result.current.data?.pages[0].data.map((s) => s.id)).toEqual(['s1']))
    const url = firstUrl(fetchMock)
    expect(url.searchParams.get('sort')).toBe('activity')
    expect(url.searchParams.get('pinned')).toBe('false')
    expect(client.getQueryData(queryKeys.session.sessions.workspace('/repo', 'activity'))).toBeDefined()
  })
})

describe('useAllSessionsQuery', () => {
  it('lists unpinned sessions across workspaces and stays idle when disabled', async () => {
    const fetchMock = listFetch([session('s1', { workspace: '/a' })])
    const wrapper = queryWrapper(noRetryClient())

    const idle = renderHook(() => useAllSessionsQuery(false), { wrapper })
    expect(idle.result.current.fetchStatus).toBe('idle')

    const { result } = renderHook(() => useAllSessionsQuery(), { wrapper })
    await waitFor(() => expect(result.current.data?.pages[0].data[0].id).toBe('s1'))
    const url = firstUrl(fetchMock)
    expect(url.searchParams.get('sort')).toBe('activity')
    expect(url.searchParams.get('workspace')).toBeNull()
    expect(url.searchParams.getAll('workspaces')).toEqual([])
    expect(url.searchParams.get('pinned')).toBe('false')
  })
})

describe('usePinnedSessionsQuery', () => {
  it('asks for pinned sessions and keeps only pinned rows', async () => {
    const fetchMock = listFetch([session('p1', { title: 'P', pinned_at: '2026-10-01T00:00:00Z' }), session('plain')])

    const { result } = renderHook(() => usePinnedSessionsQuery(), { wrapper: queryWrapper(noRetryClient()) })
    await waitFor(() => expect(result.current.data?.pages[0].data.map((s) => s.id)).toEqual(['p1']))
    expect(firstUrl(fetchMock).searchParams.get('pinned')).toBe('true')
  })
})

describe('useSetSessionPinnedMutation', () => {
  it('moves the row into Pinned before the server answers, then refetches the lists', async () => {
    const { fetchMock, release } = heldFetch()
    const client = listClient()
    const row = session('s1', { workspace: '/repo' })
    client.setQueryData(queryKeys.session.sessions.workspace('/repo'), page([row]))
    client.setQueryData(queryKeys.session.sessions.pinned(), page([]))
    const realInvalidate = client.invalidateQueries.bind(client)
    const invalidate = mock((...args: unknown[]) => realInvalidate(...(args as Parameters<typeof realInvalidate>)))
    client.invalidateQueries = invalidate as unknown as typeof client.invalidateQueries

    const { result } = renderHook(() => useSetSessionPinnedMutation(), { wrapper: queryWrapper(client) })
    act(() => { result.current.mutate({ id: 's1', pinned: true }) })

    await waitFor(() => {
      const pinned = client.getQueryData<ReturnType<typeof page>>(queryKeys.session.sessions.pinned())
      expect(pinned?.pages[0].data.map((s) => s.id)).toEqual(['s1'])
    })
    const ws = client.getQueryData<ReturnType<typeof page>>(queryKeys.session.sessions.workspace('/repo'))
    expect(ws?.pages[0].data[0].pinned_at).toBeTruthy()
    const init = fetchMock.mock.calls[0][1] as RequestInit | undefined
    expect(init?.method).toBe('PATCH')
    expect(JSON.parse(String(init?.body))).toEqual({ pinned: true })

    release(new Response(JSON.stringify({ ...row, pinned_at: '2026-10-19T00:00:00Z' })))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.session.sessions.all() })
  })

  it('restores the previous pin when the server refuses', async () => {
    refusingFetch(422)
    const client = listClient()
    const pinnedAt = '2026-10-01T00:00:00Z'
    client.setQueryData(queryKeys.session.sessions.pinned(), page([session('s1', { pinned_at: pinnedAt })]))

    const { result } = renderHook(() => useSetSessionPinnedMutation(), { wrapper: queryWrapper(client) })
    await act(async () => {
      await result.current.mutateAsync({ id: 's1', pinned: false }).catch(() => {})
    })
    const pinned = client.getQueryData<ReturnType<typeof page>>(queryKeys.session.sessions.pinned())
    expect(pinned?.pages[0].data[0].pinned_at).toBe(pinnedAt)
  })
})

describe('useActiveSessionsQuery', () => {
  it('asks the server for running and waiting sessions in one page', async () => {
    const fetchMock = listFetch([session('s1', { needs_input: true })])

    const { result } = renderHook(() => useActiveSessionsQuery(), { wrapper: queryWrapper(noRetryClient()) })

    await waitFor(() => expect(result.current.data?.pages[0].data[0].id).toBe('s1'))
    const url = firstUrl(fetchMock)
    expect(url.pathname).toBe('/api/agent/sessions')
    expect(url.searchParams.get('active')).toBe('true')
  })
})

describe('useSessionSearchQuery', () => {
  it('searches titles on the server and stays idle without a query', async () => {
    const fetchMock = listFetch([session('m1', { title: 'Migration plan' })])
    const wrapper = queryWrapper(noRetryClient())

    const idle = renderHook(() => useSessionSearchQuery(''), { wrapper })
    expect(idle.result.current.fetchStatus).toBe('idle')
    expect(fetchMock).not.toHaveBeenCalled()

    const { result } = renderHook(() => useSessionSearchQuery('migr'), { wrapper })
    await waitFor(() => expect(result.current.data?.pages[0].data[0].id).toBe('m1'))
    expect(firstUrl(fetchMock).searchParams.get('q')).toBe('migr')
  })
})

describe('useUpdateSessionTitleMutation', () => {
  // The server does not broadcast a rename, and the header reads the title
  // from the agent store rather than the session lists.
  it('updates the title of the session on screen', async () => {
    globalThis.fetch = mock(async (_input: unknown) => new Response(JSON.stringify(session('current', { title: 'Renamed' })))) as unknown as typeof fetch
    useAgentStore.setState({ sessionId: 'current', sessionTitle: 'Old' })

    const { result } = renderHook(() => useUpdateSessionTitleMutation(), { wrapper: queryWrapper(mutationClient()) })
    await result.current.mutateAsync({ id: 'current', title: 'Renamed' })

    expect(useAgentStore.getState().sessionTitle).toBe('Renamed')
  })

  const row = session('s1', { title: 'Old', workspace: '/repo' })
  const titleIn = (client: QueryClient) =>
    client.getQueryData<ReturnType<typeof page>>(queryKeys.session.sessions.workspace('/repo'))?.pages[0].data[0].title
  /** The agent store shows session s1 titled Old, and so does the /repo list. */
  function renamingS1() {
    useAgentStore.setState({ sessionId: 's1', sessionTitle: 'Old' })
    const client = mutationClient()
    client.setQueryData(queryKeys.session.sessions.workspace('/repo'), page([row]))
    return { client, result: renderHook(() => useUpdateSessionTitleMutation(), { wrapper: queryWrapper(client) }).result }
  }

  it('shows the new title before the server answers', async () => {
    const { release } = heldFetch()
    const { client, result } = renamingS1()
    act(() => { result.current.mutate({ id: 's1', title: 'New' }) })

    await waitFor(() => expect(titleIn(client)).toBe('New'))
    expect(useAgentStore.getState().sessionTitle).toBe('New')
    release(new Response(JSON.stringify({ ...row, title: 'New' })))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
  })

  it('puts the old title back when the server refuses', async () => {
    refusingFetch(422)
    const { client, result } = renamingS1()
    await act(async () => {
      await result.current.mutateAsync({ id: 's1', title: 'New' }).catch(() => {})
    })
    expect(titleIn(client)).toBe('Old')
    expect(useAgentStore.getState().sessionTitle).toBe('Old')
  })
})

describe('useDeleteSessionMutation', () => {
  const rows = [session('s1', { title: 'Keep', workspace: '/repo' }), session('s2', { title: 'Drop', workspace: '/repo' })]
  const idsIn = (client: QueryClient) =>
    client.getQueryData<ReturnType<typeof page>>(queryKeys.session.sessions.workspace('/repo'))?.pages[0].data.map((s) => s.id)
  /** The /repo list holds s1 and s2. */
  function deleting() {
    const client = mutationClient()
    client.setQueryData(queryKeys.session.sessions.workspace('/repo'), page(rows))
    return { client, result: renderHook(() => useDeleteSessionMutation(), { wrapper: queryWrapper(client) }).result }
  }
  const noContentFetch = () => {
    const fetchMock = mock(async () => new Response(null, { status: 204 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    return fetchMock
  }

  it('drops the row before the server answers, without refetching every list after', async () => {
    const { fetchMock, release } = heldFetch()
    const { client, result } = deleting()
    client.setQueryData(queryKeys.session.sessions.pinned(), page([{ ...rows[1], pinned_at: '2026-10-01T00:00:00Z' }]))
    act(() => { result.current.mutate('s2') })

    await waitFor(() => expect(idsIn(client)).toEqual(['s1']))
    expect(client.getQueryData<ReturnType<typeof page>>(queryKeys.session.sessions.pinned())?.pages[0].data).toEqual([])

    release(new Response(null, { status: 204 }))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    // Only the DELETE: the lists are already right, so nothing re-reads them.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('puts the row back when the server refuses', async () => {
    refusingFetch(500)
    const { client, result } = deleting()
    await act(async () => {
      await result.current.mutateAsync('s2').catch(() => {})
    })
    expect(idsIn(client)).toEqual(['s1', 's2'])
  })

  it('holds the DELETE for the undo window, and Undo puts the row back without calling the server', async () => {
    const fetchMock = noContentFetch()
    const { client, result } = deleting()

    const undo = new AbortController()
    act(() => { result.current.mutate({ id: 's2', holdMs: 60_000, undo: undo.signal }) })
    await waitFor(() => expect(idsIn(client)).toEqual(['s1']))

    act(() => undo.abort())
    await waitFor(() => expect(idsIn(client)).toEqual(['s1', 's2']))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('Undo puts back only its own row, where it was, and keeps what changed since', async () => {
    noContentFetch()
    const { client, result } = deleting()
    const key = queryKeys.session.sessions.workspace('/repo')
    client.setQueryData(key, page(['a', 'b', 'c', 'd'].map((id) => session(id))))
    const undo = new AbortController()
    act(() => { result.current.mutate({ id: 'b', holdMs: 60_000, undo: undo.signal }) })
    await waitFor(() => expect(idsIn(client)).toEqual(['a', 'c', 'd']))
    // Meanwhile: another delete, a rename and a new session.
    client.setQueryData(key, page([session('new'), session('a', { title: 'Renamed' }), session('d')]))

    act(() => undo.abort())
    await waitFor(() => expect(idsIn(client)).toEqual(['new', 'a', 'b', 'd']))
    expect(client.getQueryData<ReturnType<typeof page>>(key)?.pages[0].data[1].title).toBe('Renamed')
  })

  it('deletes once the undo window passes', async () => {
    const fetchMock = noContentFetch()
    const { client, result } = deleting()
    act(() => { result.current.mutate({ id: 's2', holdMs: 5, undo: new AbortController().signal }) })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(idsIn(client)).toEqual(['s1'])
  })
})
