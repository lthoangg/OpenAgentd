import type React from 'react'
import { useRef } from 'react'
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
import { DraftSessionRow, SessionRow, SessionRowsSkeleton, ShowMoreRow, useStableSessionHandlers, type MenuPoint, type SessionDeleteHandler } from './SessionRow'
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
  draftActive = false,
  mobileLongPressActions = false,
  className = 'space-y-px py-0.5',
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
  /** Worktree names by path; sessions there carry the name as a tag. */
  checkoutNames?: ReadonlyMap<string, string>
  currentSessionId?: string
  runningSessions?: SessionResponse[]
  /** The session whose title is being edited in place, if any. */
  editingSessionId?: string | null
  collapsed?: boolean
  showDetails?: boolean
  /** A new-session draft for this workspace is open: show it on top. */
  draftActive?: boolean
  mobileLongPressActions?: boolean
  className?: string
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
  const collapsed = collapsedProp
  const sessions = useWorkspaceSessionsQuery(multiCheckout ? paths : path, !collapsed)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = sessions
  // An older server ignores the multi-checkout filter and sends every
  // workspace's sessions, so keep only the listed checkouts.
  const listed = (session: SessionResponse) => !multiCheckout || paths.includes(session.workspace ?? '')
  // Collapsed, only working sessions show; pinned ones already sit in Pinned,
  // and a delegated session sits under its parent.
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
  // A delegated session is listed under its parent's row, never on its own.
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
  const listRef = useRef<HTMLDivElement>(null)
  useFlipReorder(listRef)

  return (
    <div ref={listRef} className={className ? `relative ${className}` : 'relative'}>
      {draftActive && <DraftSessionRow />}
      {!collapsed && sessions.isLoading && <SessionRowsSkeleton />}
      {!collapsed && sessions.isError && workspaceSessions.length === 0 && (
        <LoadError message="Couldn't load chats." retrying={sessions.isRefetching} onRetry={() => { void sessions.refetch() }} className="my-1" />
      )}
      {workspaceSessions.length === 0 && !collapsed && !sessions.isLoading && !sessions.isError && !draftActive && (
        // The icon sits in the status-mark slot, so the words line up with the titles.
        // ``data-workspace-empty``: the phone hides the whole workspace (index.css).
        <div data-workspace-empty="" className="contents">
          <EmptyState compact icon={MessageCircle} title="No chats yet" className="px-1.5 py-1" />
        </div>
      )}
      {rows.map((session) => {
        const isCurrent = session.id === currentSessionId
        const workspace = session.workspace || path
        return (
          <Collapsible key={session.id} open={!collapsed || workingIds.has(session.id)}>
          <SessionRow
            session={session}
            isCurrent={isCurrent}
            isEditing={session.id === editingSessionId}
            currentSessionId={currentSessionId}
            path={workspace}
            checkoutName={checkoutNames?.get(workspace) ?? null}
            showDetails={showDetails}
            mobileLongPressActions={mobileLongPressActions}
            {...handlers}
          />
          </Collapsible>
        )
      })}
      <Collapsible open={!collapsed && hasNextPage === true} motion="input">
        <ShowMoreRow loading={isFetchingNextPage} count={nextPageCount(sessions.data, WORKSPACE_SESSION_PAGE_SIZE)} onLoadMore={() => { void fetchNextPage() }} />
      </Collapsible>
    </div>
  )
}
