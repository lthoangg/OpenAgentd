/**
 * The Dashboard's data: the active sessions (the list the sidebar's Needs you
 * already reads, so no new request), the workspace tree for each checkout's
 * repository, and `workspace/status` once per checkout for its branch. A
 * session whose work ends stays a minute as Done, then leaves; an unread one
 * stays as Done until it is read, and reading it removes it at once.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { getCodingWorkspaceStatus, getCodingWorkspaceTree } from '@/api/client'
import type { SessionResponse, WorkspaceStatusResponse } from '@/api/types'
import { queryKeys } from '@/queries'
import { useActiveSessionsQuery, useRecentChatsQuery } from '@/queries/useSessionsQuery'
import { sessionActivity } from '@/lib/active-sessions'
import { useUnreadStore } from '@/stores/useUnreadStore'
import { buildDashboard, checkoutsToRead, type DashboardModel } from './model'

/** How long a finished session stays, as Done. */
export const DONE_MS = 60_000
const TREE_STALE_MS = 60_000
const STATUS_STALE_MS = 15_000

/** `clock: false` stops the elapsed-time clock (the phone's Dashboard while a chat covers it). */
export function useDashboardData(options: { pollTail: boolean; clock?: boolean }): { model: DashboardModel; loading: boolean } {
  const clock = options.clock ?? true
  const queryClient = useQueryClient()
  const activeQuery = useActiveSessionsQuery()
  const active = useMemo(() => activeQuery.data?.pages.flatMap((page) => page.data) ?? [], [activeQuery.data])
  const tree = useQuery({ queryKey: queryKeys.coding.tree(), queryFn: getCodingWorkspaceTree, staleTime: TREE_STALE_MS })
  // A session that leaves the active list just finished: keep it a minute.
  const previous = useRef<SessionResponse[]>([])
  const [done, setDone] = useState<Array<{ session: SessionResponse; at: number }>>([])
  useEffect(() => {
    if (!activeQuery.data) return
    const ids = new Set(active.map((s) => s.id))
    const left = previous.current.filter((s) => !ids.has(s.id))
    previous.current = active
    const at = Date.now()
    setDone((list) => {
      const kept = list.filter((d) => !ids.has(d.session.id))
      const added = left.filter((s) => !kept.some((d) => d.session.id === s.id)).map((session) => ({ session, at }))
      return added.length || kept.length !== list.length ? [...kept, ...added] : list
    })
    // A branch may have moved: read the checkout's status again.
    if (left.some((s) => s.workspace)) {
      for (const s of left) if (s.workspace) void queryClient.invalidateQueries({ queryKey: queryKeys.coding.status(s.workspace) })
      void queryClient.invalidateQueries({ queryKey: ['dashboard-statuses'] })
    }
  }, [active, activeQuery.data, queryClient])

  // Reading a finished session ends its minute at once.
  useEffect(() => useUnreadStore.subscribe(({ ids }, before) => {
    const read = before.ids.filter((id) => !ids.includes(id))
    if (read.length) setDone((list) => list.filter((d) => !read.includes(d.session.id)))
  }), [])

  // Unread ones come from the recent chats, which also hold those that
  // finished while the Dashboard was closed. One older than that page is
  // left to the sidebar.
  const unreadIds = useUnreadStore((state) => state.ids)
  const recent = useRecentChatsQuery(unreadIds.length > 0).data
  const doneSessions = useMemo(() => {
    const finished = done.map((d) => d.session)
    const listed = new Set([...finished, ...active.filter((s) => sessionActivity(s) !== 'idle')].map((s) => s.id))
    const unread = recent?.pages.flatMap((page) => page.data).filter((s) => unreadIds.includes(s.id) && !listed.has(s.id)) ?? []
    return [...finished, ...unread]
  }, [active, done, recent, unreadIds])
  const checkouts = useMemo(() => checkoutsToRead(active, tree.data, doneSessions), [active, tree.data, doneSessions])
  // One read for every checkout, each through its own status key, so the
  // header and the canvas share the answers. (Not `useQueries`: it would
  // join the startup bundle's shared vendor chunk.)
  const statuses = useQuery({
    queryKey: ['dashboard-statuses', checkouts],
    // `null`: the read failed. A checkout not in the answer is still being read.
    queryFn: () => Promise.all(checkouts.map((workspace) => queryClient.fetchQuery({
      queryKey: queryKeys.coding.status(workspace),
      queryFn: ({ signal }) => getCodingWorkspaceStatus(workspace, signal),
      staleTime: STATUS_STALE_MS,
    }).then(
      (status): [string, WorkspaceStatusResponse | null] => [workspace, status],
      (): [string, null] => [workspace, null],
    ))),
    // One more checkout is a new key: the others keep their branch meanwhile.
    placeholderData: keepPreviousData,
    enabled: checkouts.length > 0,
    staleTime: STATUS_STALE_MS,
  }).data
  const statusByCheckout = useMemo(() => new Map(statuses), [statuses])

  // The clock that drops Done rows; a card's times tick on their own (SessionCard).
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!clock) return
    // Back on top: catch up at once, then every 5 s.
    const tick = () => setNow(Date.now())
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 5_000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [clock])
  useEffect(() => {
    if (done.some((d) => now - d.at >= DONE_MS)) setDone((list) => list.filter((d) => now - d.at < DONE_MS))
  }, [done, now])

  // A peek shows the running call's last lines: read them while it is open.
  useEffect(() => {
    if (!options.pollTail) return
    const timer = window.setInterval(() => { void activeQuery.refetch() }, 2_000)
    return () => window.clearInterval(timer)
  }, [activeQuery, options.pollTail])

  const model = useMemo(
    () => buildDashboard(active, tree.data, (c) => statusByCheckout.get(c), doneSessions),
    [active, tree.data, statusByCheckout, doneSessions],
  )
  return { model, loading: activeQuery.isLoading }
}
