import type { InfiniteData, QueryClient } from '@tanstack/react-query'
import type { CacheInvalidation } from '@/stores/useAgentStore'
import type { SessionActivity, SessionPageResponse, SessionResponse, TeamResponse } from '@/api/types'
// The keys module, not the ``@/queries`` barrel: the barrel re-exports hooks
// that import this bridge, which would make an import cycle.
import { queryKeys } from '@/queries/keys'

type BridgeQueryClient = Pick<
  QueryClient,
  'invalidateQueries' | 'setQueryData' | 'setQueriesData' | 'getQueriesData' | 'getQueryState' | 'getQueryData'
>

/** What a row patch needs of the query client. */
type PatchClient = Pick<QueryClient, 'getQueriesData' | 'getQueryData' | 'getQueryState' | 'setQueryData' | 'invalidateQueries'>

/**
 * Write a row patch into one cached query, leaving it as due for a refetch
 * as it was. A patch mirrors one row; it does not make the query current,
 * but TanStack marks any written query fresh and valid, so a list
 * invalidated while off screen (a phone's Sessions page behind a chat) would
 * never read itself again. An unchanged query is not written at all.
 */
function writePatch<T>(client: PatchClient, queryKey: readonly unknown[], old: T, next: T): void {
  if (next === old || next === undefined) return
  const state = client.getQueryState(queryKey)
  client.setQueryData(queryKey, next, { updatedAt: state?.dataUpdatedAt })
  if (state?.isInvalidated) void client.invalidateQueries({ queryKey, exact: true, refetchType: 'none' })
}

/** Patch every cached session list (`patch` returns the list itself to leave it). */
function patchSessionLists(
  client: PatchClient,
  patch: (old: InfiniteData<SessionPageResponse>, queryKey: readonly unknown[]) => InfiniteData<SessionPageResponse>,
  predicate?: (queryKey: readonly unknown[]) => boolean,
): void {
  const lists = client.getQueriesData<InfiniteData<SessionPageResponse>>({
    queryKey: queryKeys.session.sessions.all(),
    ...(predicate ? { predicate: (query: { queryKey: readonly unknown[] }) => predicate(query.queryKey) } : {}),
  })
  for (const [queryKey, old] of lists) {
    if (isInfiniteSessionData(old)) writePatch(client, queryKey, old, patch(old, queryKey))
  }
}

/** Patch one session's cached detail row. */
function patchSessionDetail(client: PatchClient, sessionId: string, patch: (row: SessionResponse) => SessionResponse): void {
  const queryKey = queryKeys.session.sessions.detail(sessionId)
  const old = client.getQueryData<SessionResponse>(queryKey)
  if (old) writePatch(client, queryKey, old, patch(old))
}

export function applyCacheInvalidations(
  queryClient: BridgeQueryClient,
  events: readonly CacheInvalidation[],
): void {
  // One drain can carry a burst of tool ends from a single stream flush.
  // Invalidate each key once (a repeat cancels the refetch and sends it
  // again).
  //
  // Diffs: the changed-paths list is small and always refetched; a body is
  // cached per file (``coding.fileDiff``), so a write to known paths only
  // refreshes those files' bodies, and only the ones on screen (invalidation
  // refetches active queries alone). ``coding.diff`` is the prefix of every
  // body in the workspace.
  const keys = new Map<string, readonly unknown[]>()
  const invalidate = (queryKey: readonly unknown[]) => keys.set(JSON.stringify(queryKey), queryKey)
  for (const event of events) {
    switch (event.kind) {
      case 'coding_workspace':
        invalidate(queryKeys.coding.files(event.workspace))
        invalidate(queryKeys.coding.pages(event.workspace))
        invalidate(queryKeys.coding.changes(event.workspace))
        invalidate(queryKeys.coding.diff(event.workspace))
        invalidate(queryKeys.coding.status(event.workspace))
        break
      case 'coding_workspace_paths':
        invalidate(queryKeys.coding.files(event.workspace))
        invalidate(queryKeys.coding.pages(event.workspace))
        invalidate(queryKeys.coding.changes(event.workspace))
        invalidate(queryKeys.coding.status(event.workspace))
        for (const path of event.paths) invalidate(queryKeys.coding.fileDiff(event.workspace, path))
        break
      case 'scheduler':
        invalidate(queryKeys.scheduler.list())
        break
      case 'plan':
        invalidate(queryKeys.plan(event.sessionId))
        break
      case 'team':
        invalidate(queryKeys.session.team(event.sessionId))
        // Handing work to an agent changes what the sender waits for, and
        // adds a child session row to the list.
        invalidate(queryKeys.session.waiting(event.sessionId))
        invalidate(queryKeys.session.sessions.all())
        break
      case 'session_running':
        // Patch in place; only fall back to a refetch when the session is not
        // in any cached page yet (nothing to patch).
        if (!patchSessionRunning(queryClient, event.sessionId, event.running, event.needsInput ?? false)) {
          invalidate(queryKeys.session.sessions.all())
        }
        break
      case 'sessions':
        invalidate(queryKeys.session.sessions.all())
        break
      case 'turn_ended':
        if (event.workspace) invalidate(queryKeys.coding.changes(event.workspace))
        invalidate(queryKeys.settings.providers())
        break
    }
  }
  for (const queryKey of keys.values()) queryClient.invalidateQueries({ queryKey })
}

function isInfiniteSessionData(value: unknown): value is InfiniteData<SessionPageResponse> {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'pages' in value &&
    Array.isArray(value.pages),
  )
}

/**
 * Flip the turn-state flags of one session row in place.
 *
 * ``running`` and ``needs_input`` are the only turn-dependent fields on a session
 * row (the backend derives them from ``stream_store.running_session_ids()`` and
 * the open ``pending_questions`` rows), so a turn starting or finishing does not
 * need a list refetch — and must not trigger one: the list is an infinite query,
 * and TanStack refetches every loaded page **sequentially**, so flipping one
 * boolean cost N serial round trips per turn.
 *
 * ``needsInput`` defaults to ``false``: a turn that runs or finished has
 * nothing waiting on the user, and a caller reporting one leaves it off. The
 * two callers that report a waiting user — a question and an open tool
 * approval — set it.
 *
 * Returns ``true`` when the session was found in a cached page, so callers can
 * fall back to invalidation for a session that is not in the list yet (e.g. one
 * a scheduled task just created).
 *
 * ``activity`` is the server's word for the row (``SessionActivity``), sent
 * on the global turn events. Without it (the open chat's own stream, an
 * older server) a row that carries one follows the turn locally: a start
 * reads ``working``, a question ``needs_input``, and an end keeps what it
 * had, since only the server knows whether the session still waits on work
 * it started (its turn-completed event says ``waiting`` or ``idle``). A plan
 * in review needs the user with no turn running, so an end without the
 * server's word leaves it needing you (opening its chat ends a run locally).
 */
export function patchSessionRunning(
  queryClient: PatchClient,
  sessionId: string,
  running: boolean,
  needsInput: boolean = false,
  activity?: SessionActivity,
): boolean {
  let found = false
  const patchRow = (row: SessionResponse): SessionResponse => {
    const waits = needsInput || (!running && activity === undefined && row.plan_review === true && row.activity === 'needs_input')
    const nextActivity = activity
      ?? (row.activity === undefined ? undefined : waits ? 'needs_input' : running ? 'working' : row.activity === 'needs_input' ? 'idle' : row.activity)
    if (row.running === running && (row.needs_input ?? false) === waits && row.activity === nextActivity) return row
    const next: SessionResponse = { ...row, running, needs_input: waits }
    if (nextActivity === undefined) delete next.activity
    else next.activity = nextActivity
    return next
  }

  patchSessionLists(queryClient, (old) => {
    let changed = false
    const pages = old.pages.map((page) => {
      let pageChanged = false
      const data = page.data.map((session) => {
        if (session.id === sessionId) {
          found = true
          const patched = patchRow(session)
          if (patched !== session) pageChanged = true
          return patched
        }
        return session
      })
      if (!pageChanged) return page
      changed = true
      return { ...page, data }
    })
    // The original reference when nothing moved: the list is not written,
    // and subscribers of an already-correct list are not re-rendered.
    return changed ? { ...old, pages } : old
  })
  patchSessionDetail(queryClient, sessionId, patchRow)
  return found
}

/**
 * Set the server's ``activity`` on one session row (a background command
 * started or ended: ``command_status``), leaving its turn flags. ``true``
 * when a cached row had it.
 */
export function patchSessionActivity(
  queryClient: PatchClient,
  sessionId: string,
  activity: SessionActivity,
): boolean {
  let found = false
  const patchRow = (row: SessionResponse) => (row.activity === activity ? row : { ...row, activity })
  patchSessionLists(queryClient, (old) => {
    let changed = false
    const pages = old.pages.map((page) => {
      if (!page.data.some((s) => s.id === sessionId)) return page
      found = true
      const data = page.data.map((s) => (s.id === sessionId ? patchRow(s) : s))
      if (data.every((s, i) => s === page.data[i])) return page
      changed = true
      return { ...page, data }
    })
    return changed ? { ...old, pages } : old
  })
  patchSessionDetail(queryClient, sessionId, patchRow)
  return found
}

/** Session lists the server orders by ``last_message_at`` (``sort=activity``). */
function isActivitySortedList(queryKey: readonly unknown[]): boolean {
  const kind = queryKey[2]
  return (kind === 'workspace' || kind === 'checkouts' || kind === 'everywhere')
    && queryKey[queryKey.length - 1] === 'activity'
}

/** The sidebar's app-wide list, which shares the per-workspace key shape. */
const ALL_WORKSPACES = '__all_coding__'

/**
 * Whether the activity-sorted list at ``queryKey`` would hold ``session`` if it
 * were refetched: its workspace's list, a checkouts list spanning it, or an
 * app-wide one. Unpinned-only lists (all but that and the recent chats) skip pins.
 */
function listShouldHold(queryKey: readonly unknown[], session: SessionResponse): boolean {
  const kind = queryKey[2]
  const scope = queryKey[3]
  if (kind === 'workspace' && scope === ALL_WORKSPACES) return true
  if (kind === 'chats') return !session.parent_session_id
  if (session.pinned_at) return false
  // Agent sessions fold under their lead's row (`top_level` lists).
  if (session.parent_session_id) return false
  // An automation's runs fold under one row (`fold_runs` lists): a run is
  // never lifted in beside it; the caller reads the list again instead.
  if (session.scheduled_task_name) return false
  if (kind === 'everywhere') return true
  if (!session.workspace) return false
  if (kind === 'workspace') return scope === session.workspace
  return kind === 'checkouts' && Array.isArray(scope) && scope.includes(session.workspace)
}

/** A cached row for ``sessionId``, from any session list or its detail. */
function findCachedRow(
  queryClient: Pick<QueryClient, 'getQueriesData' | 'getQueryData'>,
  sessionId: string,
): SessionResponse | null {
  for (const [, data] of queryClient.getQueriesData<InfiniteData<SessionPageResponse>>({ queryKey: queryKeys.session.sessions.all() })) {
    if (!isInfiniteSessionData(data)) continue
    for (const page of data.pages) {
      const row = page.data.find((session) => session.id === sessionId)
      if (row) return row
    }
  }
  const detail = queryClient.getQueryData<SessionResponse>(queryKeys.session.sessions.detail(sessionId))
  return detail ?? null
}

/**
 * A turn started or finished in ``sessionId``: the server has moved its
 * ``last_message_at`` (every saved message does). Mirror that in the cached rows and
 * move the row to the top of every activity-sorted list, so the sidebar's
 * order and age follow use. Patching ``running`` alone left a just-used
 * session in its old place, with its old age, until something refetched the
 * whole list — and refetching is what ``patchSessionRunning`` exists to avoid.
 *
 * A list that should hold the session but has not loaded it (a repository
 * shows its newest few; the session was older) gets the row from another
 * cache at its top. Otherwise a session an agent in a grouped workspace
 * messages, or an old one the user sends in, never leads its repository.
 *
 * Returns whether a row was cached anywhere; when not, there was
 * nothing to move or insert, and only a refetch can show the session.
 */
export function bumpSessionActivity(
  queryClient: PatchClient,
  sessionId: string,
  at: string = new Date().toISOString(),
): boolean {
  const newer = (current: string | null | undefined) =>
    !current || Date.parse(current) < Date.parse(at)

  patchSessionLists(queryClient, (old) => {
    let changed = false
    const pages = old.pages.map((page) => {
      if (!page.data.some((session) => session.id === sessionId && newer(session.last_message_at))) return page
      changed = true
      return { ...page, data: page.data.map((session) => (session.id === sessionId ? { ...session, last_message_at: at } : session)) }
    })
    return changed ? { ...old, pages } : old
  })

  // Read after the patch above, so the row carries the new time and turn state.
  const cachedRow = findCachedRow(queryClient, sessionId)

  patchSessionLists(queryClient, (old, queryKey) => {
    if (old.pages.length === 0) return old
    if (old.pages[0].data[0]?.id === sessionId) return old
    const pageIndex = old.pages.findIndex((page) => page.data.some((session) => session.id === sessionId))
    if (pageIndex < 0) {
      if (!cachedRow || !listShouldHold(queryKey, cachedRow)) return old
      const row = newer(cachedRow.last_message_at) ? { ...cachedRow, last_message_at: at } : cachedRow
      const [first, ...rest] = old.pages
      return { ...old, pages: [{ ...first, data: [row, ...first.data] }, ...rest] }
    }
    const row = old.pages[pageIndex].data.find((session) => session.id === sessionId)!
    const pages = old.pages.map((page, index) => {
      const data = index === pageIndex ? page.data.filter((session) => session.id !== sessionId) : page.data
      return index === 0 ? { ...page, data: [row, ...data] } : index === pageIndex ? { ...page, data } : page
    })
    return { ...old, pages }
  }, isActivitySortedList)

  patchSessionDetail(queryClient, sessionId, (old) => (newer(old.last_message_at) ? { ...old, last_message_at: at } : old))
  return cachedRow !== null
}

export function patchSessionTitle(
  queryClient: PatchClient,
  sessionId: string,
  title: string,
): void {
  patchSessionDetail(queryClient, sessionId, (old) => (old.title === title ? old : { ...old, title }))
  patchSessionLists(queryClient, (old) => {
    if (!old.pages.some((page) => page.data.some((s) => s.id === sessionId && s.title !== title))) return old
    return {
      ...old,
      pages: old.pages.map((page) => ({
        ...page,
        data: page.data.map((s) => (s.id === sessionId ? { ...s, title } : s)),
      })),
    }
  })
}

/**
 * A session's live goal changed (``session_goal``): set ``goal_status`` on
 * its cached rows so the sidebar dot follows without a list refetch.
 * ``null`` means no live goal.
 */
export function patchSessionGoalStatus(
  queryClient: PatchClient,
  sessionId: string,
  status: 'active' | 'paused' | null,
): void {
  const same = (current: SessionResponse['goal_status']) => (current ?? null) === status
  patchSessionDetail(queryClient, sessionId, (old) => (same(old.goal_status) ? old : { ...old, goal_status: status }))
  patchSessionLists(queryClient, (old) => {
    let changed = false
    const pages = old.pages.map((page) => {
      if (!page.data.some((s) => s.id === sessionId && !same(s.goal_status))) return page
      changed = true
      return { ...page, data: page.data.map((s) => (s.id === sessionId ? { ...s, goal_status: status } : s)) }
    })
    return changed ? { ...old, pages } : old
  })
}

function prependSessionToInfiniteData(
  old: InfiniteData<SessionPageResponse> | undefined,
  session: SessionResponse,
): InfiniteData<SessionPageResponse> | undefined {
  if (!isInfiniteSessionData(old)) return old
  if (old.pages.some((page) => page.data.some((item) => item.id === session.id))) return old
  const [first, ...rest] = old.pages
  if (!first) return old
  return {
    ...old,
    pages: [
      {
        ...first,
        data: [session, ...first.data],
      },
      ...rest,
    ],
  }
}

export function prependSession(
  queryClient: Pick<QueryClient, 'setQueryData'>,
  session: SessionResponse,
): void {
  queryClient.setQueryData<InfiniteData<SessionPageResponse>>(
    queryKeys.session.sessions.infinite(),
    (old) => prependSessionToInfiniteData(old, session),
  )
}

export function prependWorkspaceSession(
  queryClient: Pick<QueryClient, 'setQueryData' | 'setQueriesData'>,
  workspace: string,
  session: SessionResponse,
): void {
  // Prefix match: one cache per sort order of the same workspace.
  queryClient.setQueriesData<InfiniteData<SessionPageResponse>>(
    { queryKey: queryKeys.session.sessions.workspace(workspace) },
    (old) => prependSessionToInfiniteData(old, session),
  )
  // A repository's sidebar list also spans its worktrees.
  queryClient.setQueriesData<InfiniteData<SessionPageResponse>>(
    {
      queryKey: queryKeys.session.sessions.checkoutsAll(),
      predicate: (query) => {
        const paths = query.queryKey[3]
        return Array.isArray(paths) && paths.includes(workspace)
      },
    },
    (old) => prependSessionToInfiniteData(old, session),
  )
}

/** A deleted session leaves its sender's team roster. */
export function removeFromTeam(
  queryClient: Pick<QueryClient, 'setQueryData'>,
  childSessionId: string,
  parentSessionId?: string | null,
): void {
  if (!parentSessionId) return
  queryClient.setQueryData<TeamResponse>(
    queryKeys.session.team(parentSessionId),
    (old) => (old ? { ...old, team: old.team.filter((m) => m.session_id !== childSessionId) } : old),
  )
}
