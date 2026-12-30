import { useInfiniteQuery, useMutation, useQueryClient, useQuery, type InfiniteData, type QueryClient } from '@tanstack/react-query'
import { listSessions, deleteSession, updateSessionTitle, listWaiting, setSessionPinned, stopCommand } from '@/api/client'
import type { SessionPageResponse, SessionResponse, WaitingItem } from '@/api/types'
import { queryKeys } from './keys'
import { applyOptimisticTitle, applySessionRename } from './session-rename'
import { removeFromTeam } from '@/stores/cache-invalidation-bridge'
import { broadcastMessage } from '@/lib/broadcast-channel'
import { SESSION_PAGE_SIZE, WORKSPACE_SESSION_PAGE_SIZE } from '@/lib/session-pages'

const CODING_WORKSPACE_SMOOTHING_MS = 5000

type SessionPages = InfiniteData<SessionPageResponse, string | null>

function keepRows(data: SessionPages, keep: (session: SessionResponse) => boolean): SessionPages {
  return { ...data, pages: data.pages.map((page) => ({ ...page, data: page.data.filter(keep) })) }
}

/** `now` with the row `id` of `before` in it again, after the nearest row it followed that is still there. */
function putRowBack(now: SessionPages, before: SessionPages, id: string): SessionPages {
  const rows = before.pages.flatMap((page) => page.data)
  const at = rows.findIndex((row) => row.id === id)
  if (at < 0 || now.pages.length === 0 || now.pages.some((page) => page.data.some((row) => row.id === id))) return now
  const spot = (of: string) => now.pages.flatMap((page, p) => page.data.flatMap((row, i) => (row.id === of ? [{ p, i: i + 1 }] : [])))[0]
  const { p, i } = rows.slice(0, at).reverse().map((row) => spot(row.id)).find(Boolean) ?? { p: 0, i: 0 }
  return { ...now, pages: now.pages.map((page, n) => (n === p ? { ...page, data: [...page.data.slice(0, i), rows[at], ...page.data.slice(i)] } : page)) }
}

// Module-level so TanStack memoizes the projection per cache update. An older
// server ignores ``pinned``, so the client enforces the filter too.
const withoutPinned = (data: SessionPages) => keepRows(data, (session) => !session.pinned_at)
const onlyPinned = (data: SessionPages) => keepRows(data, (session) => Boolean(session.pinned_at))

/** Every session list here is in recent-activity order (newest message first). */
const SORT = 'activity' as const

/**
 * Every coding session, most recently active first; also warmed on connect.
 * A plain object, not ``infiniteQueryOptions``: many tests mock the module.
 */
export function codingSessionsQueryOptions() {
  return {
    queryKey: queryKeys.session.sessions.workspace('__all_coding__', SORT),
    queryFn: ({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) =>
      listSessions(pageParam, SESSION_PAGE_SIZE, { sort: SORT }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: SessionPageResponse) =>
      lastPage.has_more ? lastPage.next_cursor : undefined,
  }
}

export function useSessionsQuery() {
  return useInfiniteQuery(codingSessionsQueryOptions())
}

/**
 * Sessions in one workspace, or in several checkouts at once (a repository
 * and its worktrees). A single path keeps the per-workspace key and filter;
 * several use the ``workspaces`` filter, which an older server ignores, so
 * callers filter the rows they show.
 *
 * Pinned sessions live in the sidebar's Pinned section, so they are left out
 * here (server-side, and by ``select`` for an older server).
 */
export function useWorkspaceSessionsQuery(
  workspace: string | readonly string[],
  enabled = true,
) {
  const sort = SORT
  const paths = typeof workspace === 'string' ? [workspace] : workspace
  const single = paths.length === 1 ? paths[0] : null
  return useInfiniteQuery({
    queryKey: single !== null
      ? queryKeys.session.sessions.workspace(single, sort)
      : queryKeys.session.sessions.checkouts(paths, sort),
    queryFn: ({ pageParam, signal }) =>
      listSessions(
        pageParam,
        WORKSPACE_SESSION_PAGE_SIZE,
        single !== null
          ? { workspace: single, sort, pinned: false, topLevel: true, foldRuns: true }
          : { workspaces: paths, sort, pinned: false, topLevel: true, foldRuns: true },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: SessionPageResponse) =>
      lastPage.has_more ? lastPage.next_cursor : undefined,
    select: withoutPinned,
    enabled: enabled && paths.length > 0,
    staleTime: CODING_WORKSPACE_SMOOTHING_MS,
    // The global event stream patches these rows in place and resyncs after
    // any gap; a focus refetch re-read every loaded page of every workspace
    // in the sidebar, one request per page, on each alt-tab.
    refetchOnWindowFocus: false,
  })
}

/**
 * Every unpinned session across workspaces, most recently active first: the
 * sidebar's Status / Date / None views. Only fetched while one is shown.
 */
export function useAllSessionsQuery(enabled = true) {
  const sort = SORT
  return useInfiniteQuery({
    queryKey: queryKeys.session.sessions.everywhere(sort),
    queryFn: ({ pageParam, signal }) => listSessions(pageParam, SESSION_PAGE_SIZE, { sort, pinned: false, topLevel: true, foldRuns: true }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: SessionPageResponse) =>
      lastPage.has_more ? lastPage.next_cursor : undefined,
    select: withoutPinned,
    enabled,
    staleTime: CODING_WORKSPACE_SMOOTHING_MS,
    refetchOnWindowFocus: false,
  })
}

/**
 * Every pinned session, most recently pinned first (one page). Kept in the
 * infinite-list shape so in-place row patches (turn state, titles) reach it.
 */
export function usePinnedSessionsQuery() {
  return useInfiniteQuery({
    queryKey: queryKeys.session.sessions.pinned(),
    queryFn: ({ signal }) => listSessions(null, 100, { pinned: true }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: () => undefined,
    select: onlyPinned,
  })
}

/**
 * Pin or unpin a session. Patches ``pinned_at`` in every cached list first so
 * the row moves at once, then refetches the lists (here and, via the
 * broadcast channel, in other windows) to settle order and membership.
 */
export function useSetSessionPinnedMutation() {
  const queryClient = useQueryClient()
  const patch = (id: string, pinnedAt: string | null) => {
    queryClient.setQueriesData<SessionPages>({ queryKey: queryKeys.session.sessions.all() }, (old) => {
      if (!old || !Array.isArray(old.pages)) return old
      return {
        ...old,
        pages: old.pages.map((page) => ({
          ...page,
          data: page.data.map((session) => (session.id === id ? { ...session, pinned_at: pinnedAt } : session)),
        })),
      }
    })
  }
  return useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) => setSessionPinned(id, pinned),
    onMutate: async ({ id, pinned }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.session.sessions.pinned() })
      const row = findCachedSession(queryClient, id)
      const previous = row?.pinned_at ?? null
      const pinnedAt = pinned ? new Date().toISOString() : null
      patch(id, pinnedAt)
      if (pinned && row) {
        // Show it in Pinned straight away, even when that list has not
        // loaded it yet.
        queryClient.setQueryData<SessionPages>(queryKeys.session.sessions.pinned(), (old) => {
          if (!old || old.pages.some((page) => page.data.some((session) => session.id === id))) return old
          const [first, ...rest] = old.pages
          const pinnedRow = { ...row, pinned_at: pinnedAt }
          return { ...old, pages: [{ ...(first ?? { data: [], next_cursor: null, has_more: false }), data: [pinnedRow, ...(first?.data ?? [])] }, ...rest] }
        })
      }
      return { previous }
    },
    onError: (_err, { id }, context) => {
      patch(id, context?.previous ?? null)
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
      broadcastMessage({ type: 'cache_invalidated', events: [{ kind: 'sessions' }] })
    },
  })
}

/** The row of session ``id`` in any loaded session list, or ``null``. */
export function findCachedSession(queryClient: ReturnType<typeof useQueryClient>, id: string): SessionResponse | null {
  for (const [, data] of queryClient.getQueriesData<SessionPages>({ queryKey: queryKeys.session.sessions.all() })) {
    if (!data || !Array.isArray(data.pages)) continue
    for (const page of data.pages) {
      const row = page.data.find((session) => session.id === id)
      if (row) return row
    }
  }
  return null
}

/**
 * Every session running or waiting on the user, whatever page it sits on.
 * Kept in the infinite-list shape so the in-place row patches (turn state,
 * titles) reach it like any other session list; the global event stream
 * refetches it when a session joins or leaves. Callers filter the rows they
 * show (waiting on the user, or at work).
 */
export function useActiveSessionsQuery() {
  return useInfiniteQuery({
    queryKey: queryKeys.session.sessions.active(),
    queryFn: ({ signal }) => listSessions(null, SESSION_PAGE_SIZE, { active: true }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: () => undefined,
  })
}

/**
 * The newest chats across every workspace, pinned ones included and agent
 * sessions left out (one page): where the Dashboard finds its unread ones.
 */
export function useRecentChatsQuery(enabled: boolean) {
  return useInfiniteQuery({
    queryKey: queryKeys.session.sessions.chats(),
    queryFn: ({ signal }) => listSessions(null, 100, { sort: SORT, topLevel: true }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: () => undefined,
    enabled,
  })
}

const SEARCH_PAGE_SIZE = 30

/**
 * Sessions whose title contains ``query``, newest first (first page only).
 * An older server ignores ``q`` and sends a normal page, so callers filter
 * the rows they show.
 */
export function useSessionSearchQuery(query: string) {
  return useInfiniteQuery({
    queryKey: queryKeys.session.sessions.search(query),
    queryFn: ({ signal }) => listSessions(null, SEARCH_PAGE_SIZE, { query }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: () => undefined,
    enabled: query.length > 0,
  })
}

export function useUpdateSessionTitleMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => updateSessionTitle(id, title),
    // The new title shows at once; a refusal puts the old one back.
    onMutate: async ({ id, title }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.session.sessions.all() })
      return { undo: applyOptimisticTitle(queryClient, id, title) }
    },
    onError: (_error, _vars, context) => context?.undo(),
    onSuccess: (updated) => applySessionRename(queryClient, updated),
  })
}

export type DeleteSessionTarget =
  | string
  | {
    id: string
    parent_session_id?: string | null
    holdMs?: number
    undo?: AbortSignal
    /** Also remove the OpenAgentd worktree it ran in, when unused and safe. */
    removeWorktree?: boolean
  }

class DeleteUndone extends Error {}

/** Waits `ms`, ending early (and still deleting) when the page goes away;
 * rejects when `undo` aborts. */
function holdForUndo(ms: number, undo: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (undo?.aborted) { reject(new DeleteUndone()); return }
    const finish = () => {
      clearTimeout(timer)
      undo?.removeEventListener('abort', cancel)
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', finish)
      resolve()
    }
    const cancel = () => {
      clearTimeout(timer)
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', finish)
      reject(new DeleteUndone())
    }
    const timer = setTimeout(finish, ms)
    undo?.addEventListener('abort', cancel, { once: true })
    if (typeof window !== 'undefined') window.addEventListener('pagehide', finish, { once: true })
  })
}

/**
 * Delete a session. The row leaves every cached list at once; a refusal
 * restores the lists. Success leaves them as they are (already right) and
 * only marks them stale, rather than re-reading every loaded page of every
 * list in sequence.
 *
 * With `holdMs` and an `undo` signal, the DELETE waits out an undo window
 * first: aborting the signal puts the row back and never calls the server.
 */
export function useDeleteSessionMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (target: DeleteSessionTarget) => {
      const id = typeof target === 'string' ? target : target.id
      const parentId = typeof target === 'string' ? null : target.parent_session_id
      if (typeof target !== 'string' && target.holdMs) await holdForUndo(target.holdMs, target.undo)
      const result = await deleteSession(id, { removeWorktree: typeof target !== 'string' && target.removeWorktree === true })
      return { id, parentId, worktree: result?.worktree ?? null }
    },
    onMutate: async (target) => {
      const id = typeof target === 'string' ? target : target.id
      const parentId = typeof target === 'string' ? null : target.parent_session_id
      await queryClient.cancelQueries({ queryKey: queryKeys.session.sessions.all() })
      const lists = queryClient.getQueriesData<SessionPages>({ queryKey: queryKeys.session.sessions.all() })
      queryClient.setQueriesData<SessionPages>({ queryKey: queryKeys.session.sessions.all() }, (old) =>
        old && Array.isArray(old.pages) ? keepRows(old, (session) => session.id !== id) : old,
      )
      removeFromTeam(queryClient, id, parentId)
      return { lists }
    },
    onError: (_error, target, context) => {
      // Only this row, into the lists as they are now: other rows may have
      // been deleted, renamed or added since.
      const id = typeof target === 'string' ? target : target.id
      for (const [key, before] of context?.lists ?? []) {
        if (!before || !Array.isArray(before.pages)) continue
        queryClient.setQueryData<SessionPages>(key, (now) => now && putRowBack(now, before, id))
      }
      queryClient.invalidateQueries({ queryKey: ['session', 'team'] })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all(), refetchType: 'none' })
      queryClient.invalidateQueries({ queryKey: ['session', 'team'] })
      // The automations that ran in it went with it.
      queryClient.invalidateQueries({ queryKey: queryKeys.scheduler.list() })
    },
  })
}

/**
 * The sessions a finished turn still waits for. Turn and team events
 * invalidate it (`use-global-event-stream`, `cache-invalidation-bridge`), so
 * it is never polled. A server too old to have the route answers 404: no
 * retry, and the line it feeds stays hidden.
 */
export function sessionWaitingQuery(sessionId: string | null | undefined) {
  return {
    queryKey: queryKeys.session.waiting(sessionId ?? ''),
    queryFn: () => listWaiting(sessionId!),
    enabled: Boolean(sessionId),
    staleTime: 5000,
    retry: false,
  } as const
}

/**
 * The waiting items worth showing: sessions running or stopped on the
 * person, and background commands (always running). An idle session owes
 * no work in progress, so the line, its list and the Goal tab's count all
 * leave it out.
 */
export function activeWaiting(items: readonly WaitingItem[] | undefined): WaitingItem[] {
  return (items ?? []).filter((item) => item.state !== 'idle')
}

/**
 * Stop one of a session's background commands by its number, then read the
 * waiting list again (a command that had already ended is simply gone).
 * `client` is for a caller rendered outside the app's provider.
 */
export function useStopCommand(sessionId: string | null | undefined, client?: QueryClient) {
  const queryClient = useQueryClient(client)
  return useMutation(
    {
      mutationFn: (number: number) => stopCommand(sessionId ?? '', number),
      onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.session.waiting(sessionId ?? '') }),
    },
    queryClient,
  )
}

export function useSessionWaitingQuery(sessionId: string | null | undefined, enabled = true) {
  const options = sessionWaitingQuery(sessionId)
  return useQuery({ ...options, enabled: options.enabled && enabled })
}
