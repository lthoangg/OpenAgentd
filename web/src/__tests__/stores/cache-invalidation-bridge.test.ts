/**
 * applyCacheInvalidations — pure event-to-invalidation mapping.
 *
 * The agent store's SSE reducer enqueues ``CacheInvalidation`` events
 * onto its ``cacheInvalidations`` queue; the coding route drains
 * the queue and hands events to ``applyCacheInvalidations``, which
 * translates them to ``queryClient.invalidateQueries`` calls.
 *
 * These tests pin the kind→queryKey mapping.  Any change to a
 * ``queryKeys.*`` factory used by the bridge will surface here.
 */
import { describe, it, expect, mock } from 'bun:test'
import { QueryClient, type InfiniteData } from '@tanstack/react-query'
import { bumpSessionActivity, removeFromTeam, applyCacheInvalidations, patchSessionActivity, patchSessionGoalStatus, patchSessionRunning, patchSessionTitle, prependSession, prependWorkspaceSession } from '@/stores/cache-invalidation-bridge'
import { queryKeys } from '@/queries'
import type { CacheInvalidation } from '@/stores/useAgentStore'
import type { SessionPageResponse, SessionResponse } from '@/api/types'

function makeMockClient() {
  return {
    invalidateQueries: mock(() => Promise.resolve()),
    // ``coding_workspace_paths`` branch reads/writes the cached diff
    // via ``get/setQueryData``; the legacy tests below don't exercise
    // that branch so the stubs just satisfy the BridgeQueryClient
    // type without observing behaviour.
    getQueryData: mock(() => undefined),
    getQueriesData: mock(() => []),
    getQueryState: mock(() => undefined),
    setQueryData: mock(() => undefined),
    setQueriesData: mock(() => []),
  }
}

describe('applyCacheInvalidations', () => {
  it('maps `workspace_files` event to team.files(sessionId)', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [{ kind: 'workspace_files', sessionId: 'sid-123' }])
    expect(client.invalidateQueries).toHaveBeenCalledTimes(1)
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.session.files('sid-123'),
    })
  })

  it('maps `coding_workspace` event to files, Preview pages, changed paths, every diff body and status', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [
      { kind: 'coding_workspace', workspace: '/Users/me/proj' },
    ])
    expect(client.invalidateQueries).toHaveBeenCalledTimes(5)
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.coding.pages('/Users/me/proj'),
    })
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.coding.files('/Users/me/proj'),
    })
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.coding.changes('/Users/me/proj'),
    })
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.coding.diff('/Users/me/proj'),
    })
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.coding.status('/Users/me/proj'),
    })
  })

  it('maps `scheduler` event to scheduler.list()', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [{ kind: 'scheduler' }])
    expect(client.invalidateQueries).toHaveBeenCalledTimes(1)
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.scheduler.list(),
    })
  })

  it('maps `team` event to the roster, what the session waits for, and the session list (a new child row)', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [{ kind: 'team', sessionId: 'lead-123' }])
    expect(client.invalidateQueries).toHaveBeenCalledTimes(3)
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.session.team('lead-123'),
    })
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.session.waiting('lead-123'),
    })
    expect(client.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.session.sessions.all(),
    })
  })

  it('uses the exact key shape ["scheduler", "list"] (regression guard)', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [{ kind: 'scheduler' }])
    const call = client.invalidateQueries.mock.calls[0][0] as { queryKey: readonly unknown[] }
    expect(call.queryKey).toEqual(['scheduler', 'list'])
  })

  it('uses the exact key shape ["session", "files", sessionId] (regression guard)', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [{ kind: 'workspace_files', sessionId: 'sid-xyz' }])
    const call = client.invalidateQueries.mock.calls[0][0] as { queryKey: readonly unknown[] }
    expect(call.queryKey).toEqual(['session', 'files', 'sid-xyz'])
  })

  it('maps `plan` event to the exact key ["plan", sessionId]', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [{ kind: 'plan', sessionId: 'sid-plan' }])
    expect(client.invalidateQueries).toHaveBeenCalledTimes(1)
    const call = client.invalidateQueries.mock.calls[0][0] as { queryKey: readonly unknown[] }
    expect(call.queryKey).toEqual(['plan', 'sid-plan'])
  })

  // ── Multiple-event drains ───────────────────────────────────────────────

  it('processes a batch of events in order, one invalidateQueries call per event', () => {
    const client = makeMockClient()
    const events: CacheInvalidation[] = [
      { kind: 'scheduler' },
      { kind: 'workspace_files', sessionId: 'sid-1' },
      { kind: 'plan', sessionId: 'sid-1' },
    ]
    applyCacheInvalidations(client, events)
    expect(client.invalidateQueries).toHaveBeenCalledTimes(3)
    expect(client.invalidateQueries.mock.calls[0][0]).toEqual({
      queryKey: queryKeys.scheduler.list(),
    })
    expect(client.invalidateQueries.mock.calls[1][0]).toEqual({
      queryKey: queryKeys.session.files('sid-1'),
    })
    expect(client.invalidateQueries.mock.calls[2][0]).toEqual({
      queryKey: queryKeys.plan('sid-1'),
    })
  })

  it('invalidates a key once when a batch repeats it', () => {
    // A repeated invalidate is not free: it cancels the in-flight refetch
    // and sends it again.
    const client = makeMockClient()
    applyCacheInvalidations(client, [
      { kind: 'scheduler' },
      { kind: 'scheduler' },
      { kind: 'scheduler' },
    ])
    expect(client.invalidateQueries).toHaveBeenCalledTimes(1)
    expect(client.invalidateQueries.mock.calls[0][0]).toEqual({
      queryKey: queryKeys.scheduler.list(),
    })
  })

  it('preserves per-event sessionId across mixed sessions', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [
      { kind: 'workspace_files', sessionId: 'sid-A' },
      { kind: 'workspace_files', sessionId: 'sid-B' },
      { kind: 'plan', sessionId: 'sid-A' },
    ])
    expect(client.invalidateQueries).toHaveBeenCalledTimes(3)
    expect(client.invalidateQueries.mock.calls[0][0]).toEqual({
      queryKey: queryKeys.session.files('sid-A'),
    })
    expect(client.invalidateQueries.mock.calls[1][0]).toEqual({
      queryKey: queryKeys.session.files('sid-B'),
    })
    expect(client.invalidateQueries.mock.calls[2][0]).toEqual({
      queryKey: queryKeys.plan('sid-A'),
    })
  })

  // ── Empty queue ─────────────────────────────────────────────────────────

  it('is a no-op for an empty event list', () => {
    const client = makeMockClient()
    applyCacheInvalidations(client, [])
    expect(client.invalidateQueries).toHaveBeenCalledTimes(0)
  })
})

// ─── patchSessionTitle ────────────────────────────────────────────────────
//
// Regression coverage for the title_update bridge in the coding route.  The
// session list is an *infinite* query, so cached data is shaped as
// ``InfiniteData<SessionPageResponse>`` (``{ pages, pageParams }``) — an
// earlier version typed it as ``SessionResponse[]`` and the updater
// silently no-op'd.  Sidebar only refreshed on full reload.
//
// These tests use a real ``QueryClient`` (not a mock) so they exercise
// the same ``setQueriesData`` matching, immutability, and update-skip
// behaviour the production code relies on.

function makeSession(id: string, title: string | null): SessionResponse {
  return {
    id,
    title,
    agent_name: 'lead',
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
  }
}

function seedInfinite(
  client: QueryClient,
  pages: SessionResponse[][],
  key: readonly unknown[] = queryKeys.session.sessions.infinite(),
): void {
  const data: InfiniteData<SessionPageResponse> = {
    pages: pages.map((rows, i) => ({
      data: rows,
      next_cursor: i < pages.length - 1 ? `cursor-${i}` : null,
      has_more: i < pages.length - 1,
    })),
    pageParams: pages.map((_, i) => (i === 0 ? null : `cursor-${i - 1}`)),
  }
  client.setQueryData(key, data)
}

function readInfinite(client: QueryClient): InfiniteData<SessionPageResponse> | undefined {
  return client.getQueryData<InfiniteData<SessionPageResponse>>(
    queryKeys.session.sessions.infinite(),
  )
}

describe('patchSessionTitle', () => {
  it('updates the title of a session on the first page', () => {
    const client = new QueryClient()
    seedInfinite(client, [
      [makeSession('s1', 'Old A'), makeSession('s2', 'Keep B')],
    ])

    patchSessionTitle(client, 's1', 'New A')

    const after = readInfinite(client)!
    expect(after.pages[0].data[0]).toEqual({ ...makeSession('s1', 'Old A'), title: 'New A' })
    expect(after.pages[0].data[1]).toEqual(makeSession('s2', 'Keep B'))
  })

  it('updates a session on a non-first page (multi-page cache)', () => {
    // Regression for the original bug: prior code mapped over the wrapper
    // object, so any session on page 2+ would never get patched.
    const client = new QueryClient()
    seedInfinite(client, [
      [makeSession('s1', 'A'), makeSession('s2', 'B')],
      [makeSession('s3', 'Old C'), makeSession('s4', 'D')],
      [makeSession('s5', 'E')],
    ])

    patchSessionTitle(client, 's3', 'New C')

    const after = readInfinite(client)!
    expect(after.pages[1].data[0].title).toBe('New C')
    // Other rows untouched.
    expect(after.pages[0].data.map((s) => s.title)).toEqual(['A', 'B'])
    expect(after.pages[1].data[1].title).toBe('D')
    expect(after.pages[2].data[0].title).toBe('E')
  })

  it('preserves InfiniteData wrapper shape (pages, pageParams, page meta)', () => {
    // If the patch ever flattened the wrapper or dropped pageParams,
    // useInfiniteQuery would refetch the next page from scratch.
    const client = new QueryClient()
    seedInfinite(client, [
      [makeSession('s1', 'A')],
      [makeSession('s2', 'B')],
    ])
    const before = readInfinite(client)!

    patchSessionTitle(client, 's1', 'A2')

    const after = readInfinite(client)!
    expect(after.pageParams).toEqual(before.pageParams)
    expect(after.pages).toHaveLength(2)
    expect(after.pages[0].next_cursor).toBe('cursor-0')
    expect(after.pages[0].has_more).toBe(true)
    expect(after.pages[1].next_cursor).toBeNull()
    expect(after.pages[1].has_more).toBe(false)
  })

  it('produces a new top-level reference but reuses untouched page references', () => {
    // Immutability matters for React: the wrapper and the touched page
    // must be new references so subscribers re-render, but unrelated
    // pages should keep their identity to avoid pointless re-renders.
    const client = new QueryClient()
    seedInfinite(client, [
      [makeSession('s1', 'Old')],
      [makeSession('s2', 'Untouched')],
    ])
    const before = readInfinite(client)!

    patchSessionTitle(client, 's1', 'New')

    const after = readInfinite(client)!
    expect(after).not.toBe(before)
    expect(after.pages[0]).not.toBe(before.pages[0])
    expect(after.pages[0].data[0]).not.toBe(before.pages[0].data[0])
    // Note: the current implementation rebuilds every page object via
    // ``pages.map``; that is acceptable but means we cannot assert
    // ``after.pages[1] === before.pages[1]``.  We *can* assert that
    // every row inside the untouched page kept its identity, which is
    // what matters for React row-level memoisation.
    expect(after.pages[1].data[0]).toBe(before.pages[1].data[0])
  })

  it('no-ops cleanly when sessionId is not present in any page', () => {
    // The matching session may live on a page that hasn't been fetched
    // yet — the patch must not throw or corrupt the cache.
    const client = new QueryClient()
    seedInfinite(client, [
      [makeSession('s1', 'A'), makeSession('s2', 'B')],
    ])
    const before = readInfinite(client)!

    patchSessionTitle(client, 'missing-id', 'Whatever')

    const after = readInfinite(client)!
    // Titles unchanged.
    expect(after.pages[0].data.map((s) => s.title)).toEqual(['A', 'B'])
    // Row identities preserved (no churn for unrelated subscribers).
    expect(after.pages[0].data[0]).toBe(before.pages[0].data[0])
    expect(after.pages[0].data[1]).toBe(before.pages[0].data[1])
  })

  it('does not seed an empty wrapper when the cache has never been populated', () => {
    // Before useSessionsQuery runs (e.g. before the user opens the
    // sidebar), the cache is empty.  setQueriesData must not create a
    // bogus ``{ pages: [], pageParams: [] }`` entry that would later
    // confuse the hook.
    const client = new QueryClient()

    patchSessionTitle(client, 's1', 'Anything')

    expect(readInfinite(client)).toBeUndefined()
  })

  it('handles empty pages without throwing', () => {
    // The backend can return an empty first page (no sessions yet);
    // mapping over a zero-length data array is the trivial case.
    const client = new QueryClient()
    seedInfinite(client, [[]])

    patchSessionTitle(client, 's1', 'New')

    const after = readInfinite(client)!
    expect(after.pages[0].data).toEqual([])
  })

  it('replaces a null title (initial state from the server)', () => {
    // SessionResponse.title is nullable; the very first title_update
    // always replaces null.  Falsy-coalescing bugs would surface here.
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', null)]])

    patchSessionTitle(client, 's1', 'First Title')

    expect(readInfinite(client)!.pages[0].data[0].title).toBe('First Title')
  })

  it('overwrites a previous title on a subsequent title_update', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'First')]])

    patchSessionTitle(client, 's1', 'Second')
    patchSessionTitle(client, 's1', 'Third')

    expect(readInfinite(client)!.pages[0].data[0].title).toBe('Third')
  })

  it('only patches the row whose id matches (no accidental cross-session writes)', () => {
    const client = new QueryClient()
    seedInfinite(client, [
      [makeSession('s1', 'A'), makeSession('s2', 'B'), makeSession('s3', 'C')],
    ])

    patchSessionTitle(client, 's2', 'B-NEW')

    const titles = readInfinite(client)!.pages[0].data.map((s) => s.title)
    expect(titles).toEqual(['A', 'B-NEW', 'C'])
  })

  it('preserves non-title fields on the patched session', () => {
    // If the spread were ever inverted (``{ title, ...s }``) the patch
    // would silently lose a server-side title, but more dangerously a
    // missing ``id`` / ``agent_name`` would break the sidebar row.
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'Old')]])

    patchSessionTitle(client, 's1', 'New')

    const row = readInfinite(client)!.pages[0].data[0]
    expect(row).toEqual({
      id: 's1',
      title: 'New',
      agent_name: 'lead',
      created_at: '2025-01-01T00:00:00Z',
      updated_at: '2025-01-01T00:00:00Z',
    })
  })

  it('patches the detail cache while leaving unrelated team caches alone', () => {
    // ``queryKeys.session.sessions.all()`` returns ``['session', 'sessions']``
    // and matches every key starting with that prefix (the infinite key is
    // ``['session', 'sessions', 'infinite']``). Detail caches are not infinite
    // data, so update them directly; unrelated ``team.*`` caches stay intact.
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'Old')]])
    client.setQueryData(queryKeys.session.sessions.detail('s1'), makeSession('s1', 'Detail'))
    client.setQueryData(queryKeys.session.files('s1'), ['file-a.txt'])
    client.setQueryData(queryKeys.agentRegistry(), { lead: 'x' })

    patchSessionTitle(client, 's1', 'New')

    expect(readInfinite(client)!.pages[0].data[0].title).toBe('New')
    expect(client.getQueryData(queryKeys.session.sessions.detail('s1'))).toEqual(makeSession('s1', 'New'))
    expect(client.getQueryData(queryKeys.session.files('s1'))).toEqual(['file-a.txt'])
    expect(client.getQueryData(queryKeys.agentRegistry())).toEqual({ lead: 'x' })
  })
})

describe('prependSession', () => {
  it('does not mutate workspace session caches when prepending the global session list', () => {
    const client = new QueryClient()
    const workspaceKey = queryKeys.session.sessions.workspace('/repo/other')
    seedInfinite(client, [[makeSession('other', 'Other')]], workspaceKey)

    expect(() => prependSession(client, makeSession('new', null))).not.toThrow()

    expect(client.getQueryData<InfiniteData<SessionPageResponse>>(workspaceKey)?.pages[0].data.map((s) => s.id)).toEqual(['other'])
    expect(readInfinite(client)).toBeUndefined()
  })

  it('adds a new session to the top of the first cached page', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'A')]])

    prependSession(client, makeSession('new', null))

    expect(readInfinite(client)?.pages[0].data.map((s) => s.id)).toEqual(['new', 's1'])
  })

  it('does not duplicate an already cached session', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'A')]])

    prependSession(client, makeSession('s1', 'A'))
    prependSession(client, makeSession('s1', 'A'))

    expect(readInfinite(client)?.pages[0].data.map((s) => s.id)).toEqual(['s1'])
  })

  it('adds a coding session to the top of the workspace cache', () => {
    const client = new QueryClient()
    const key = queryKeys.session.sessions.workspace('/repo/project')
    seedInfinite(client, [[makeSession('s1', 'A')]], key)

    prependWorkspaceSession(client, '/repo/project', makeSession('new', null))

    expect(client.getQueryData<InfiniteData<SessionPageResponse>>(key)?.pages[0].data.map((s) => s.id)).toEqual(['new', 's1'])
  })

  it('keeps existing visible workspace rows when prepending beyond the first-page size', () => {
    const client = new QueryClient()
    const key = queryKeys.session.sessions.workspace('/repo/project')
    seedInfinite(client, [[
      makeSession('s1', 'A'),
      makeSession('s2', 'B'),
      makeSession('s3', 'C'),
      makeSession('s4', 'D'),
      makeSession('s5', 'E'),
    ]], key)

    prependWorkspaceSession(client, '/repo/project', makeSession('new', null))

    expect(client.getQueryData<InfiniteData<SessionPageResponse>>(key)?.pages[0].data.map((s) => s.id)).toEqual([
      'new',
      's1',
      's2',
      's3',
      's4',
      's5',
    ])
  })

  it('adds a session to every multi-checkout list that includes its workspace', () => {
    const client = new QueryClient()
    const withWorktree = queryKeys.session.sessions.checkouts(['/repo/project', '/wt/task-a'])
    const otherRepo = queryKeys.session.sessions.checkouts(['/repo/other', '/wt/task-b'])
    seedInfinite(client, [[makeSession('s1', 'A')]], withWorktree)
    seedInfinite(client, [[makeSession('s2', 'B')]], otherRepo)

    prependWorkspaceSession(client, '/wt/task-a', makeSession('new', null))

    const ids = (key: readonly unknown[]) =>
      client.getQueryData<InfiniteData<SessionPageResponse>>(key)?.pages[0].data.map((s) => s.id)
    expect(ids(withWorktree)).toEqual(['new', 's1'])
    expect(ids(otherRepo)).toEqual(['s2'])
  })
})

// ─── patchSessionRunning ──────────────────────────────────────────────────
//
// ``running`` is the only turn-dependent field on a session row, so a turn
// starting/finishing patches it in place. Invalidating instead would refetch
// every loaded page of the infinite session list *sequentially* — N round
// trips to flip one boolean, on every turn.

describe('patchSessionRunning', () => {
  // The open chat's own stream ends its run locally; only the server knows
  // whether the session still waits on work it started.
  it("keeps the server's waiting when the chat's own stream ends the run", () => {
    const client = new QueryClient()
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), running: false, activity: 'waiting' as const }]])

    patchSessionRunning(client, 's1', false)
    expect(readInfinite(client)!.pages[0].data[0].activity).toBe('waiting')
    // A new turn reads working, and a question needs input.
    patchSessionRunning(client, 's1', true)
    expect(readInfinite(client)!.pages[0].data[0].activity).toBe('working')
    patchSessionRunning(client, 's1', true, true)
    expect(readInfinite(client)!.pages[0].data[0].activity).toBe('needs_input')
    // The server's word wins.
    patchSessionRunning(client, 's1', false, false, 'idle')
    expect(readInfinite(client)!.pages[0].data[0].activity).toBe('idle')
  })

  it('adds no activity to a row from an older server', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'A')]])
    patchSessionRunning(client, 's1', true)
    expect('activity' in readInfinite(client)!.pages[0].data[0]).toBe(false)
  })

  // Opening a session whose plan waits for review closes its stream at
  // once (no turn runs); that must not drop it from Needs you.
  it('keeps a plan in review needing you when the chat\'s own stream ends the run', () => {
    const client = new QueryClient()
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), running: false, needs_input: true, plan_review: true, activity: 'needs_input' as const }]])
    patchSessionRunning(client, 's1', false)
    const row = readInfinite(client)!.pages[0].data[0]
    expect([row.activity, row.needs_input]).toEqual(['needs_input', true])
    // The server's word still wins once the plan is decided.
    patchSessionRunning(client, 's1', true, false, 'working')
    expect(readInfinite(client)!.pages[0].data[0].activity).toBe('working')
  })

  it('patches the flag across pages and reports the session as found', () => {
    const client = new QueryClient()
    seedInfinite(client, [
      [makeSession('s1', 'A'), makeSession('s2', 'B')],
      [makeSession('s3', 'C')],
    ])

    expect(patchSessionRunning(client, 's3', true)).toBe(true)

    const after = readInfinite(client)!
    expect(after.pages[1].data[0].running).toBe(true)
    // Untouched rows keep their identity — no needless re-render.
    expect(after.pages[0].data[0].running).toBeUndefined()
  })

  it('clears needs_input by default, because a patched turn is not waiting', () => {
    const client = new QueryClient()
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), running: true, needs_input: true }]])

    // The answer resumed the turn: still running, no longer waiting.
    patchSessionRunning(client, 's1', true)

    expect(readInfinite(client)!.pages[0].data[0].needs_input).toBe(false)
  })

  it('marks a session as waiting when asked to', () => {
    const client = new QueryClient()
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), running: true }]])

    patchSessionRunning(client, 's1', true, true)

    const row = readInfinite(client)!.pages[0].data[0]
    expect(row.needs_input).toBe(true)
    expect(row.running).toBe(true)
  })

  it('returns the identical cache object when running and needs_input both match', () => {
    const client = new QueryClient()
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), running: true, needs_input: true }]])
    const first = readInfinite(client)

    expect(patchSessionRunning(client, 's1', true, true)).toBe(true)
    expect(readInfinite(client)).toBe(first)
  })

  it('reports not-found when the session is absent, so callers can refetch', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'A')]])

    expect(patchSessionRunning(client, 'missing', true)).toBe(false)
  })

  it('returns the identical cache object when the flag already matches', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'A')]])
    patchSessionRunning(client, 's1', true)
    const first = readInfinite(client)

    // Same value again: must not produce a new object, or every subscriber
    // re-renders on each duplicate agent_status event.
    expect(patchSessionRunning(client, 's1', true)).toBe(true)
    expect(readInfinite(client)).toBe(first)
  })

  it('also patches the session detail entry', () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.detail('s1'), makeSession('s1', 'A'))

    patchSessionRunning(client, 's1', true)

    expect(client.getQueryData<SessionResponse>(queryKeys.session.sessions.detail('s1'))?.running).toBe(true)
  })

  it('patches workspace-scoped session lists too (sessions.all prefix)', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'A')]], queryKeys.session.sessions.workspace('/ws'))

    expect(patchSessionRunning(client, 's1', true)).toBe(true)

    const after = client.getQueryData<InfiniteData<SessionPageResponse>>(
      queryKeys.session.sessions.workspace('/ws'),
    )!
    expect(after.pages[0].data[0].running).toBe(true)
  })

  it('patches a delegated session in the list like any other row', () => {
    const client = new QueryClient()
    const lead = makeSession('lead-1', 'Lead')
    const child = { ...makeSession('child-1', 'child'), parent_session_id: 'lead-1', running: true }
    seedInfinite(client, [[lead, child]])

    expect(patchSessionRunning(client, 'child-1', false)).toBe(true)

    const [leadRow, childRow] = readInfinite(client)!.pages[0].data
    expect([leadRow.running, childRow.running]).toEqual([lead.running, false])
  })
})

describe('patchSessionTitle', () => {
  it('retitles a delegated session in the list', () => {
    const client = new QueryClient()
    seedInfinite(client, [[{ ...makeSession('child-1', null), parent_session_id: 'lead-1' }]])

    patchSessionTitle(client, 'child-1', 'agent#1')

    expect(readInfinite(client)!.pages[0].data[0].title).toBe('agent#1')
  })
})

/**
 * Real cache for the patch (so containment is genuinely exercised) with a spy
 * on ``invalidateQueries`` to prove whether the fallback fired.
 */
function makeSpiedBridgeClient(client: QueryClient) {
  const invalidateQueries = mock(() => Promise.resolve())
  return {
    invalidateQueries,
    bridge: {
      invalidateQueries,
      getQueryData: client.getQueryData.bind(client),
      getQueriesData: client.getQueriesData.bind(client),
      getQueryState: client.getQueryState.bind(client),
      setQueryData: client.setQueryData.bind(client),
      setQueriesData: client.setQueriesData.bind(client),
    },
  }
}

describe('applyCacheInvalidations — session_running', () => {
  it('patches in place without invalidating when the session is cached', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'A')]])
    const { invalidateQueries, bridge } = makeSpiedBridgeClient(client)

    applyCacheInvalidations(bridge, [{ kind: 'session_running', sessionId: 's1', running: true }])

    expect(invalidateQueries).not.toHaveBeenCalled()
    expect(readInfinite(client)!.pages[0].data[0].running).toBe(true)
  })

  it('falls back to invalidation for a session not in any cached page', () => {
    const client = new QueryClient()
    seedInfinite(client, [[makeSession('s1', 'A')]])
    const { invalidateQueries, bridge } = makeSpiedBridgeClient(client)

    applyCacheInvalidations(bridge, [{ kind: 'session_running', sessionId: 'new-sid', running: true }])

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.session.sessions.all(),
    })
  })
})

// A patch mirrors one row; it does not make a list current. TanStack marks
// any written query fresh and valid, so a list invalidated while off screen
// (a phone's Sessions page behind a chat) never read itself again.
describe('row patches keep a list due for its refetch', () => {
  const lists = (client: QueryClient) => {
    const holding = queryKeys.session.sessions.agents('lead')
    const other = queryKeys.session.sessions.workspace('/elsewhere', 'activity')
    seedInfinite(client, [[makeSession('s1', 'A')]], holding)
    seedInfinite(client, [[makeSession('s9', 'Z')]], other)
    const before = client.getQueryState(holding)!.dataUpdatedAt
    void client.invalidateQueries({ queryKey: queryKeys.session.sessions.all(), refetchType: 'none' })
    return { holding, other, before }
  }
  const patches: [string, (client: QueryClient) => void][] = [
    ['patchSessionRunning', (client) => patchSessionRunning(client, 's1', true)],
    ['patchSessionActivity', (client) => patchSessionActivity(client, 's1', 'working')],
    ['bumpSessionActivity', (client) => bumpSessionActivity(client, 's1')],
    ['patchSessionTitle', (client) => patchSessionTitle(client, 's1', 'B')],
    ['patchSessionGoalStatus', (client) => patchSessionGoalStatus(client, 's1', 'active')],
  ]
  for (const [name, patch] of patches) {
    it(`${name} patches the row and leaves every list invalidated`, () => {
      const client = new QueryClient()
      const { holding, other, before } = lists(client)
      patch(client)
      expect(client.getQueryState(holding)?.isInvalidated).toBe(true)
      expect(client.getQueryState(holding)?.dataUpdatedAt).toBe(before)
      expect(client.getQueryState(other)?.isInvalidated).toBe(true)
    })
  }
})

describe('removeFromTeam', () => {
  it("removes a deleted session from its sender's team roster", () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.team('lead-1'), {
      team: [
        { session_id: 'sub-1', handle: 'explorer#1' },
        { session_id: 'sub-2', handle: 'explorer#2' },
      ],
    })

    removeFromTeam(client, 'sub-1', 'lead-1')

    const teamCache = client.getQueryData<{ team: { session_id: string }[] }>(queryKeys.session.team('lead-1'))
    expect(teamCache?.team.map((m) => m.session_id)).toEqual(['sub-2'])
  })

  it('leaves the cache alone without a sender', () => {
    const client = new QueryClient()
    removeFromTeam(client, 'sub-1', null)
    expect(client.getQueryCache().getAll()).toEqual([])
  })
})

// ─── bumpSessionActivity ──────────────────────────────────────────────────
//
// A turn event is activity: the server moved ``last_message_at``. The cached row
// mirrors it and moves to the top of activity-sorted lists, without a refetch.

describe('bumpSessionActivity', () => {
  const AT = '2026-10-20T08:00:00.000Z'
  const ids = (client: QueryClient, key: readonly unknown[]) =>
    client.getQueryData<InfiniteData<SessionPageResponse>>(key)!.pages.map((page) => page.data.map((s) => s.id))

  it('moves the row to the top of an activity-sorted list, across pages', () => {
    const client = new QueryClient()
    const key = queryKeys.session.sessions.everywhere('activity')
    seedInfinite(client, [[makeSession('s1', 'A'), makeSession('s2', 'B')], [makeSession('s3', 'C')]], key)

    bumpSessionActivity(client, 's3', AT)

    expect(ids(client, key)).toEqual([['s3', 's1', 's2'], []])
    expect(client.getQueryData<InfiniteData<SessionPageResponse>>(key)!.pages[0].data[0].last_message_at).toBe(AT)
  })

  it('reorders workspace and checkout lists sorted by activity', () => {
    const client = new QueryClient()
    const workspace = queryKeys.session.sessions.workspace('/repo', 'activity')
    const checkouts = queryKeys.session.sessions.checkouts(['/repo', '/repo-wt'], 'activity')
    seedInfinite(client, [[makeSession('s1', 'A'), makeSession('s2', 'B')]], workspace)
    seedInfinite(client, [[makeSession('s1', 'A'), makeSession('s2', 'B')]], checkouts)

    bumpSessionActivity(client, 's2', AT)

    expect(ids(client, workspace)).toEqual([['s2', 's1']])
    expect(ids(client, checkouts)).toEqual([['s2', 's1']])
  })

  it('keeps the order of created-sorted and pinned lists but still updates the time', () => {
    const client = new QueryClient()
    const created = queryKeys.session.sessions.workspace('/repo')
    const pinned = queryKeys.session.sessions.pinned()
    seedInfinite(client, [[makeSession('s1', 'A'), makeSession('s2', 'B')]], created)
    seedInfinite(client, [[makeSession('s1', 'A'), makeSession('s2', 'B')]], pinned)

    bumpSessionActivity(client, 's2', AT)

    expect(ids(client, created)).toEqual([['s1', 's2']])
    expect(ids(client, pinned)).toEqual([['s1', 's2']])
    expect(client.getQueryData<InfiniteData<SessionPageResponse>>(created)!.pages[0].data[1].last_message_at).toBe(AT)
  })

  it('never moves a newer server time backwards, and leaves untouched lists by reference', () => {
    const client = new QueryClient()
    const key = queryKeys.session.sessions.everywhere('activity')
    const newer = { ...makeSession('s1', 'A'), last_message_at: '2026-10-21T00:00:00Z' }
    seedInfinite(client, [[newer, makeSession('s2', 'B')]], key)
    const before = client.getQueryData(key)

    bumpSessionActivity(client, 's1', AT)

    expect(client.getQueryData(key)).toBe(before)
  })

  // A session past a repository's loaded rows (an agent in a grouped
  // workspace messages an old session, or the user sends in one opened from
  // the palette) must still lead that repository's list.
  it('inserts a session missing from its workspace and checkout lists at the top', () => {
    const client = new QueryClient()
    const all = queryKeys.session.sessions.workspace('__all_coding__', 'activity')
    const workspace = queryKeys.session.sessions.workspace('/repo', 'activity')
    const checkouts = queryKeys.session.sessions.checkouts(['/repo', '/repo-wt'], 'activity')
    const old = { ...makeSession('old', 'Old'), workspace: '/repo', running: true }
    seedInfinite(client, [[old]], all)
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), workspace: '/repo' }], [{ ...makeSession('s2', 'B'), workspace: '/repo' }]], workspace)
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), workspace: '/repo' }]], checkouts)

    bumpSessionActivity(client, 'old', AT)

    expect(ids(client, workspace)).toEqual([['old', 's1'], ['s2']])
    expect(ids(client, checkouts)).toEqual([['old', 's1']])
    const inserted = client.getQueryData<InfiniteData<SessionPageResponse>>(workspace)!.pages[0].data[0]
    expect(inserted.last_message_at).toBe(AT)
    expect(inserted.running).toBe(true)
  })

  it('inserts into the all-workspaces list but leaves other workspaces alone', () => {
    const client = new QueryClient()
    const everywhere = queryKeys.session.sessions.everywhere('activity')
    const other = queryKeys.session.sessions.workspace('/other', 'activity')
    const created = queryKeys.session.sessions.workspace('/repo')
    seedInfinite(client, [[{ ...makeSession('old', 'Old'), workspace: '/repo' }]], queryKeys.session.sessions.search('Old'))
    seedInfinite(client, [[makeSession('s1', 'A')]], everywhere)
    seedInfinite(client, [[{ ...makeSession('o1', 'O'), workspace: '/other' }]], other)
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), workspace: '/repo' }]], created)
    const otherBefore = client.getQueryData(other)
    const createdBefore = client.getQueryData(created)

    bumpSessionActivity(client, 'old', AT)

    expect(ids(client, everywhere)).toEqual([['old', 's1']])
    expect(client.getQueryData(other)).toBe(otherBefore)
    expect(client.getQueryData(created)).toBe(createdBefore)
  })

  it('never inserts a pinned session into unpinned lists, nor an agent into top-level ones', () => {
    const client = new QueryClient()
    const workspace = queryKeys.session.sessions.workspace('/repo', 'activity')
    const pinnedRow = { ...makeSession('pinned', 'P'), workspace: '/repo', pinned_at: '2026-10-01T00:00:00Z' }
    const child = { ...makeSession('child', 'C'), workspace: '/repo', parent_session_id: 'lead' }
    seedInfinite(client, [[pinnedRow]], queryKeys.session.sessions.pinned())
    seedInfinite(client, [[child]], queryKeys.session.sessions.everywhere('activity'))
    seedInfinite(client, [[{ ...makeSession('s1', 'A'), workspace: '/repo' }]], workspace)

    bumpSessionActivity(client, 'pinned', AT)
    bumpSessionActivity(client, 'child', AT)

    // An agent folds under its lead's row.
    expect(ids(client, workspace)).toEqual([['s1']])
  })
})
