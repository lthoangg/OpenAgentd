import type React from 'react'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MessageCircle } from 'lucide-react'
import { useWorkspaceSessionsQuery } from '@/queries/useSessionsQuery'
import { WORKSPACE_SESSION_PAGE_SIZE, nextPageCount } from '@/lib/session-pages'
import { queryKeys } from '@/queries/keys'
import { getSession } from '@/api/client/agent'
import { useFlipReorder } from '@/hooks/useFlipReorder'
import { Collapsible } from '@/components/ui/collapsible'
import { EmptyState } from '@/components/ui/empty-state'
import type { SessionResponse } from '@/api/types'
import { sessionActivityTime } from './helpers'
import { DraftSessionRow, SessionRowsSkeleton, ShowMoreRow, useStableSessionHandlers, type MenuPoint, type SessionDeleteHandler } from './SessionRow'
import { LeadSessionRow, useUnfoldOpenAgentLeads } from './LeadSessionRow'
import { LoadError } from '@/components/ui/load-error'

export type { MenuPoint } from './SessionRow'

const noop = () => {}

/** Activity time in ms; a row with no parseable time sorts last. */
function activityMs(session: SessionResponse): number {
  const ms = Date.parse(sessionActivityTime(session) ?? '')
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms
}

export function WorkspaceSessionList({
  path,
  paths,
  checkoutNames,
  currentSessionId,
  runningSessions,
  editingSessionId = null,
  collapsed: collapsedProp = false,
  showDetails = true,
  draftWorkspace = null,
  mobileLongPressActions = false,
  className = 'space-y-px py-0.5',
  limit,
  label,
  elsewhereIds,
  onSessionSelect,
  onSessionDelete,
  onSessionEdit,
  onSessionRename = noop,
  onSessionRenameCancel = noop,
  onSessionLongPress,
  onSessionContextActions,
  onSessionPinToggle,
}: {
  path: string
  /**
   * Every checkout the list spans (a repository and its worktrees). Omit for
   * a single workspace, which lists ``path`` alone.
   */
  paths?: readonly string[]
  /** Worktree and subfolder names by path; rows there carry the name. */
  checkoutNames?: ReadonlyMap<string, string>
  currentSessionId?: string
  runningSessions?: SessionResponse[]
  /** The session whose title is being edited in place, if any. */
  editingSessionId?: string | null
  collapsed?: boolean
  showDetails?: boolean
  /** Where the open new-session draft is; it shows on top when the list covers that path. */
  draftWorkspace?: string | null
  mobileLongPressActions?: boolean
  className?: string
  /**
   * The phone's Chats: show only the latest ``limit`` chats, then a "Show all
   * N" row that unfolds the rest (and "Show fewer" back).
   */
  limit?: number
  /** The workspace's name, for the Show all row's accessible name. */
  label?: string
  /**
   * Chats already listed in another section of the page (Needs you,
   * Running): the short list skips them and shows the next latest, so no
   * chat is on the screen twice. "Show all" still lists every chat.
   */
  elsewhereIds?: ReadonlySet<string>
  onSessionSelect: (session: SessionResponse, workspacePath: string, event?: React.MouseEvent) => void
  onSessionDelete: SessionDeleteHandler
  onSessionEdit: (session: SessionResponse) => void
  onSessionRename?: (session: SessionResponse, title: string) => void
  onSessionRenameCancel?: () => void
  onSessionLongPress: (session: SessionResponse) => void
  onSessionContextActions: (session: SessionResponse, at: MenuPoint) => void
  onSessionPinToggle?: (session: SessionResponse) => void
}) {
  const multiCheckout = paths !== undefined && paths.length > 1
  const draftActive = draftWorkspace !== null && (paths ?? [path]).includes(draftWorkspace)
  const collapsed = collapsedProp
  const sessions = useWorkspaceSessionsQuery(multiCheckout ? paths : path, !collapsed)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = sessions
  // An older server ignores the multi-checkout filter and sends every
  // workspace's sessions, so keep only the listed checkouts.
  const listed = (session: SessionResponse) => !multiCheckout || paths.includes(session.workspace ?? '')
  // Collapsed, only working sessions show; pinned ones already sit in Pinned,
  // and agents fold under their lead (whose chip shows them working).
  const working = (runningSessions ?? []).filter((session) => !session.pinned_at && !session.parent_session_id)
  const workingIds = new Set(working.map((session) => session.id))
  // The loaded list stays (its cache outlives the fold), so collapsing folds
  // the idle rows away one by one around the working ones, and expanding
  // unfolds them, instead of holding the list and then swapping it.
  const loaded = sessions.data?.pages.flatMap((page) => page.data).filter(listed)
  const workspaceSessions = loaded
    ? [...loaded, ...working.filter((session) => !loaded.some((row) => row.id === session.id))]
    : collapsed ? working : []

  // The open session can sit past the loaded page (opened from the palette
  // or a link). Keep it in view: fetch it once and list it after the page.
  const loadedCurrent = currentSessionId ? workspaceSessions.some((session) => session.id === currentSessionId) : true
  const needCurrent = Boolean(currentSessionId) && !collapsed && !sessions.isLoading && !loadedCurrent && hasNextPage === true
  const current = useQuery({
    queryKey: queryKeys.session.sessions.detail(currentSessionId ?? ''),
    queryFn: () => getSession(currentSessionId as string),
    enabled: needCurrent,
    staleTime: 30_000,
    retry: false,
  })
  const currentWorkspace = current.data?.workspace ?? null
  // An open agent shows under its lead, not as a row of its own.
  const extraCurrent = needCurrent && current.data && currentWorkspace && !current.data.parent_session_id
    && (multiCheckout ? paths.includes(currentWorkspace) : currentWorkspace === path)
    ? current.data
    : null
  // Newest activity first. The open session may have been fetched past the
  // loaded page, and cached pages arrive in the order they were patched, so
  // order by time here; the sort is stable, so equal times keep server order.
  const unsortedRows = extraCurrent ? [...workspaceSessions, extraCurrent] : workspaceSessions
  const rows = unsortedRows
    .map((session) => ({ session, at: activityMs(session) }))
    .sort((a, b) => (a.at === b.at ? 0 : a.at > b.at ? -1 : 1))
    .map(({ session }) => session)

  const handlers = useStableSessionHandlers({ onSessionSelect, onSessionDelete, onSessionEdit, onSessionRename, onSessionRenameCancel, onSessionLongPress, onSessionContextActions, onSessionPinToggle })
  useUnfoldOpenAgentLeads(currentSessionId)
  const listRef = useRef<HTMLDivElement>(null)
  useFlipReorder(listRef)

  // The page's short list: the latest few, and how many there are in all
  // (the loaded rows plus what the server counted past them).
  const [showAll, setShowAll] = useState(false)
  const remaining = sessions.data?.pages.at(-1)?.remaining
  const total = typeof remaining === 'number' ? rows.length + remaining : hasNextPage ? null : rows.length
  const limited = limit !== undefined && !showAll
  // The rows the short list shows: the latest ``limit`` of those not listed
  // elsewhere. The others stay mounted, folded, so one that starts running
  // leaves the card by folding away.
  const shownIds = new Set(
    (limited && elsewhereIds ? rows.filter((session) => !elsewhereIds.has(session.id)) : rows)
      .slice(0, limited ? limit : undefined)
      .map((session) => session.id),
  )
  const elsewhereCount = limited && elsewhereIds ? rows.filter((session) => elsewhereIds.has(session.id)).length : 0
  const hasMore = limit !== undefined && (rows.length - elsewhereCount > limit || hasNextPage === true)

  return (
    <div ref={listRef} className={className ? `relative ${className}` : 'relative'}>
      {draftActive && <DraftSessionRow label={checkoutNames?.get(draftWorkspace)} />}
      {!collapsed && sessions.isLoading && (limit === undefined
        ? <SessionRowsSkeleton />
        // On the page the whole tree waits behind one placeholder (index.css).
        : <div data-workspace-loading="" className="contents" />)}
      {!collapsed && sessions.isError && workspaceSessions.length === 0 && (
        <LoadError message="Couldn't load sessions." retrying={sessions.isRefetching} onRetry={() => { void sessions.refetch() }} className="my-1" />
      )}
      {(workspaceSessions.length === 0 || (shownIds.size === 0 && hasNextPage !== true)) && !collapsed && !sessions.isLoading && !sessions.isError && !draftActive && (
        // The icon sits in the status-mark slot, so the words line up with the titles.
        // ``data-workspace-empty``: the phone hides the whole workspace (index.css).
        <div data-workspace-empty="" className="contents">
          <EmptyState compact icon={MessageCircle} title="No sessions yet" className="px-1.5 py-1" />
        </div>
      )}
      {rows.map((session) => {
        const workspace = session.workspace || path
        return (
          <Collapsible key={session.id} open={(!collapsed || workingIds.has(session.id)) && shownIds.has(session.id)}>
          <LeadSessionRow
            session={session}
            currentSessionId={currentSessionId}
            editingSessionId={editingSessionId}
            path={workspace}
            checkoutName={checkoutNames?.get(workspace) ?? null}
            showDetails={showDetails}
            mobileLongPressActions={mobileLongPressActions}
            {...handlers}
          />
          </Collapsible>
        )
      })}
      <Collapsible open={!collapsed && !limited && hasNextPage === true} motion="input">
        <ShowMoreRow loading={isFetchingNextPage} count={nextPageCount(sessions.data, WORKSPACE_SESSION_PAGE_SIZE)} onLoadMore={() => { void fetchNextPage() }} />
      </Collapsible>
      {!collapsed && hasMore && (
        <button
          type="button"
          data-workspace-show-all=""
          onClick={() => setShowAll(!showAll)}
          aria-label={showAll ? `Show fewer sessions in ${label ?? path}` : `Show all${total !== null ? ` ${total}` : ''} sessions in ${label ?? path}`}
          className="flex h-(--spacing-list-row) w-full items-center gap-1.5 rounded-control px-1.5 text-left text-meta text-(--color-text-muted) transition-colors active:bg-(--bg-key)"
        >
          {/* The status-mark slot, so the words line up with the titles. */}
          <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden="true" />
          {showAll ? 'Show fewer' : `Show all${total !== null ? ` ${total}` : ''}`}
        </button>
      )}
    </div>
  )
}
