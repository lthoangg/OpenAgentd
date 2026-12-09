import type { InfiniteData, QueryClient } from '@tanstack/react-query'
import type { CacheInvalidation } from '@/stores/useAgentStore'
import type { SessionActivity, SessionPageResponse, SessionResponse, TeamResponse } from '@/api/types'
// The keys module, not the ``@/queries`` barrel: the barrel re-exports hooks
// that import this bridge, which would make an import cycle.
import { queryKeys } from '@/queries/keys'

type BridgeQueryClient = Pick<
  QueryClient,
  'invalidateQueries' | 'setQueryData' | 'setQueriesData'
>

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
      case 'workspace_files':
        invalidate(queryKeys.session.files(event.sessionId))
        break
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
        if (!patchSessionRunning(queryClient, event.sessionId, event.running)) {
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
 * ``needsInput`` defaults to ``false``: every caller other than the
 * question-asked path is reporting a turn that is running or finished, and in
 * both cases nothing is waiting on the user.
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
 * it started (its turn-completed event says ``waiting`` or ``idle``).
 */
export function patchSessionRunning(
  queryClient: Pick<QueryClient, 'setQueriesData' | 'setQueryData'>,
  sessionId: string,
  running: boolean,
  needsInput: boolean = false,
  activity?: SessionActivity,
): boolean {
  let found = false
  const patchRow = (row: SessionResponse): SessionResponse => {
    const nextActivity = activity
      ?? (row.activity === undefined ? undefined : needsInput ? 'needs_input' : running ? 'working' : row.activity === 'needs_input' ? 'idle' : row.activity)
    if (row.running === running && (row.needs_input ?? false) === needsInput && row.activity === nextActivity) return row
    const next: SessionResponse = { ...row, running, needs_input: needsInput }
    if (nextActivity === undefined) delete next.activity
    else next.activity = nextActivity
    return next
  }

  queryClient.setQueriesData<InfiniteData<SessionPageResponse>>(
    { queryKey: queryKeys.session.sessions.all() },
    (old) => {
      if (!isInfiniteSessionData(old)) return old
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
          if (session.subagents && session.subagents.some((sub) => sub.id === sessionId)) {
            found = true
            let subChanged = false
            const newSubagents = session.subagents.map((sub) => {
              if (sub.id !== sessionId) return sub
              const patched = patchRow(sub)
              if (patched !== sub) subChanged = true
              return patched
            })
            if (subChanged) {
              pageChanged = true
              return { ...session, subagents: newSubagents }
            }
          }
          const linked = patchLinkedSession(session, sessionId, patchRow)
          if (linked) {
            found = true
            if (linked !== session) {
              pageChanged = true
              return linked
            }
          }
          return session
        })
        if (!pageChanged) return page
        changed = true
        return { ...page, data }
      })
      // Return the original reference when nothing moved so subscribers of an
      // already-correct list are not re-rendered.
      return changed ? { ...old, pages } : old
    },
  )

  queryClient.setQueryData<SessionResponse>(
    queryKeys.session.sessions.detail(sessionId),
    (old) => (old ? patchRow(old) : old),
  )

  return found
}

/**
 * Set the server's ``activity`` on one session row (a background command
 * started or ended: ``command_status``), leaving its turn flags. ``true``
 * when a cached row had it.
 */
export function patchSessionActivity(
  queryClient: Pick<QueryClient, 'setQueriesData' | 'setQueryData'>,
  sessionId: string,
  activity: SessionActivity,
): boolean {
  let found = false
  const patchRow = (row: SessionResponse) => (row.activity === activity ? row : { ...row, activity })
  queryClient.setQueriesData<InfiniteData<SessionPageResponse>>(
    { queryKey: queryKeys.session.sessions.all() },
    (old) => {
      if (!isInfiniteSessionData(old)) return old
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
    },
  )
  queryClient.setQueryData<SessionResponse>(queryKeys.session.sessions.detail(sessionId), (old) => (old ? patchRow(old) : old))
  return found
}

/**
 * ``row`` with its nested ``linked_sessions`` entry for ``sessionId`` (a
 * session another workspace ran for it) passed through ``patch``. ``null``
 * when the row does not nest that session; ``row`` itself when ``patch``
 * changed nothing.
 */
function patchLinkedSession(
  row: SessionResponse,
  sessionId: string,
  patch: (linked: SessionResponse) => SessionResponse,
): SessionResponse | null {
  const linked = row.linked_sessions
  if (!linked || !linked.some((item) => item.id === sessionId)) return null
  let changed = false
  const next = linked.map((item) => {
    if (item.id !== sessionId) return item
    const patched = patch(item)
    if (patched !== item) changed = true
    return patched
  })
  return changed ? { ...row, linked_sessions: next } : row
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
 * app-wide one. Unpinned-only lists (all but the app-wide one) skip pins.
 */
function listShouldHold(queryKey: readonly unknown[], session: SessionResponse): boolean {
  const kind = queryKey[2]
  const scope = queryKey[3]
  if (kind === 'workspace' && scope === ALL_WORKSPACES) return true
  if (session.pinned_at) return false
  if (kind === 'everywhere') return true
  if (!session.workspace) return false
  if (kind === 'workspace') return scope === session.workspace
  return kind === 'checkouts' && Array.isArray(scope) && scope.includes(session.workspace)
}

/** A cached top-level row for ``sessionId``, from any session list or its detail. */
function findTopLevelRow(
  queryClient: Pick<QueryClient, 'getQueriesData' | 'getQueryData'>,
  sessionId: string,
): SessionResponse | null {
  for (const [, data] of queryClient.getQueriesData<InfiniteData<SessionPageResponse>>({ queryKey: queryKeys.session.sessions.all() })) {
    if (!isInfiniteSessionData(data)) continue
    for (const page of data.pages) {
      const row = page.data.find((session) => session.id === sessionId)
      if (row && !row.parent_session_id) return row
    }
  }
  const detail = queryClient.getQueryData<SessionResponse>(queryKeys.session.sessions.detail(sessionId))
  return detail && !detail.parent_session_id ? detail : null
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
 * Top-level rows only: a subagent's messages do not touch its parent.
 *
 * Returns whether a top-level row was cached anywhere; when not, there was
 * nothing to move or insert, and only a refetch can show the session.
 */
export function bumpSessionActivity(
  queryClient: Pick<QueryClient, 'setQueriesData' | 'setQueryData' | 'getQueriesData' | 'getQueryData'>,
  sessionId: string,
  at: string = new Date().toISOString(),
): boolean {
  const newer = (current: string | null | undefined) =>
    !current || Date.parse(current) < Date.parse(at)

  queryClient.setQueriesData<InfiniteData<SessionPageResponse>>(
    { queryKey: queryKeys.session.sessions.all() },
    (old) => {
      if (!isInfiniteSessionData(old)) return old
      let changed = false
      const pages = old.pages.map((page) => {
        if (!page.data.some((session) => session.id === sessionId && newer(session.last_message_at))) return page
        changed = true
        return { ...page, data: page.data.map((session) => (session.id === sessionId ? { ...session, last_message_at: at } : session)) }
      })
      return changed ? { ...old, pages } : old
    },
  )

  // Read after the patch above, so the row carries the new time and turn state.
  const cachedRow = findTopLevelRow(queryClient, sessionId)

  const activityLists = queryClient.getQueriesData<InfiniteData<SessionPageResponse>>(
    { queryKey: queryKeys.session.sessions.all(), predicate: (query) => isActivitySortedList(query.queryKey) },
  )
  for (const [queryKey] of activityLists) {
    queryClient.setQueryData<InfiniteData<SessionPageResponse>>(queryKey, (old) => {
      if (!isInfiniteSessionData(old) || old.pages.length === 0) return old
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
    })
  }

  queryClient.setQueryData<SessionResponse>(
    queryKeys.session.sessions.detail(sessionId),
    (old) => (old && newer(old.last_message_at) ? { ...old, last_message_at: at } : old),
  )
  return cachedRow !== null
}

export function patchSessionTitle(
  queryClient: Pick<QueryClient, 'setQueriesData' | 'setQueryData'>,
  sessionId: string,
  title: string,
): void {
  queryClient.setQueryData<SessionResponse>(
    queryKeys.session.sessions.detail(sessionId),
    (old) => old ? { ...old, title } : old,
  )
  queryClient.setQueriesData<InfiniteData<SessionPageResponse>>(
    { queryKey: queryKeys.session.sessions.all() },
    (old) => {
      if (!isInfiniteSessionData(old)) return old
      return {
        ...old,
        pages: old.pages.map((page) => ({
          ...page,
          data: page.data.map((s) => s.id === sessionId
            ? { ...s, title }
            : (patchLinkedSession(s, sessionId, (row) => (row.title === title ? row : { ...row, title })) ?? s)),
        })),
      }
    },
  )
}

/**
 * A session's live goal changed (``session_goal``): set ``goal_status`` on
 * its cached rows so the sidebar dot follows without a list refetch.
 * ``null`` means no live goal.
 */
export function patchSessionGoalStatus(
  queryClient: Pick<QueryClient, 'setQueriesData' | 'setQueryData'>,
  sessionId: string,
  status: 'active' | 'paused' | null,
): void {
  const same = (current: SessionResponse['goal_status']) => (current ?? null) === status
  queryClient.setQueryData<SessionResponse>(
    queryKeys.session.sessions.detail(sessionId),
    (old) => (old && !same(old.goal_status) ? { ...old, goal_status: status } : old),
  )
  queryClient.setQueriesData<InfiniteData<SessionPageResponse>>(
    { queryKey: queryKeys.session.sessions.all() },
    (old) => {
      if (!isInfiniteSessionData(old)) return old
      let changed = false
      const pages = old.pages.map((page) => {
        if (!page.data.some((s) => s.id === sessionId && !same(s.goal_status))) return page
        changed = true
        return { ...page, data: page.data.map((s) => (s.id === sessionId ? { ...s, goal_status: status } : s)) }
      })
      return changed ? { ...old, pages } : old
    },
  )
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

export function removeSubagent(
  queryClient: Pick<QueryClient, 'setQueriesData' | 'setQueryData'>,
  childSessionId: string,
  parentSessionId?: string | null,
): void {
  queryClient.setQueriesData<InfiniteData<SessionPageResponse>>(
    { queryKey: queryKeys.session.sessions.all() },
    (old) => {
      if (!isInfiniteSessionData(old)) return old
      let changed = false
      const pages = old.pages.map((page) => {
        let pageChanged = false
        const data = page.data.map((session) => {
          if (parentSessionId && session.id !== parentSessionId) return session
          const existing = session.subagents ?? []
          if (!existing.some((s) => s.id === childSessionId)) return session
          pageChanged = true
          return {
            ...session,
            subagents: existing.filter((s) => s.id !== childSessionId),
          }
        })
        if (!pageChanged) return page
        changed = true
        return { ...page, data }
      })
      return changed ? { ...old, pages } : old
    },
  )

  if (parentSessionId) {
    queryClient.setQueryData<TeamResponse>(
      queryKeys.session.team(parentSessionId),
      (old) => {
        if (!old) return old
        return { ...old, team: old.team.filter((m) => m.session_id !== childSessionId) }
      },
    )
  }
}
