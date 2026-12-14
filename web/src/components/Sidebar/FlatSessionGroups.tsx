import { Fragment, useMemo, useRef } from 'react'
import { MessageCircle } from 'lucide-react'
import type { SessionResponse } from '@/api/types'
import { useFlipReorder } from '@/hooks/useFlipReorder'
import { useActiveSessionsQuery, useAllSessionsQuery } from '@/queries/useSessionsQuery'
import { SESSION_PAGE_SIZE, nextPageCount } from '@/lib/session-pages'
import { useSidebarViewStore, type SidebarGroupBy } from '@/stores/useSidebarViewStore'
import { groupSessionsByDate, groupSessionsByStatus, type SessionGroup } from './helpers'
import { SessionGroupHeader } from './SessionGroupHeader'
import { LoadError } from '@/components/ui/load-error'
import { Collapsible } from '@/components/ui/collapsible'
import { EmptyState } from '@/components/ui/empty-state'
import { DraftSessionRow, SessionRowsSkeleton, ShowMoreRow, useStableSessionHandlers, type SessionHandlers } from './SessionRow'
import { LeadSessionRow, useUnfoldOpenAgentLeads } from './LeadSessionRow'

function uniqueById(sessions: readonly SessionResponse[]): SessionResponse[] {
  const seen = new Set<string>()
  return sessions.filter((session) => {
    if (seen.has(session.id)) return false
    seen.add(session.id)
    return true
  })
}

/**
 * The sidebar's flat views: every session across workspaces in one list,
 * grouped by status (Needs you · Running · Recent), by date, or not at all.
 * Rows name their workspace. One Show more row at the bottom pages the
 * shared list, so the sidebar keeps its single scroller. Agent sessions fold
 * under their lead; one that runs or waits on the user is also a row of
 * the status groups.
 */
export function FlatSessionGroups({
  groupBy,
  currentSessionId,
  workspaceName,
  draftWorkspace = null,
  editingSessionId = null,
  showDetails = true,
  mobileLongPressActions = false,
  ...handlers
}: SessionHandlers & {
  groupBy: Exclude<SidebarGroupBy, 'project'>
  currentSessionId?: string
  workspaceName: (path: string) => string
  /** The workspace of the open new-session draft, shown on top. */
  draftWorkspace?: string | null
  editingSessionId?: string | null
  showDetails?: boolean
  mobileLongPressActions?: boolean
}) {
  const all = useAllSessionsQuery()
  const active = useActiveSessionsQuery()
  const collapsedGroups = useSidebarViewStore((s) => s.collapsedGroups)
  const toggleGroup = useSidebarViewStore((s) => s.toggleGroupCollapsed)
  const stable = useStableSessionHandlers(handlers)
  useUnfoldOpenAgentLeads(currentSessionId)
  // One root for every group, so a row moving between groups slides too.
  const listRef = useRef<HTMLDivElement>(null)
  useFlipReorder(listRef)

  // A session that moved while paging (activity order) can show up twice.
  const sessions = useMemo(
    () => uniqueById((all.data?.pages.flatMap((page) => page.data) ?? []).filter((s) => Boolean(s.workspace))),
    [all.data],
  )
  const activeSessions = useMemo(
    () => (active.data?.pages.flatMap((page) => page.data) ?? []).filter((s) => Boolean(s.workspace)),
    [active.data],
  )
  const groups: SessionGroup[] = useMemo(() => {
    if (groupBy === 'status') return groupSessionsByStatus(sessions, activeSessions)
    if (groupBy === 'date') return groupSessionsByDate(sessions)
    return sessions.length > 0 ? [{ id: 'all', label: 'All', sessions }] : []
  }, [groupBy, sessions, activeSessions])

  const renderRow = (session: SessionResponse) => (
    <Fragment key={session.id}>
    <LeadSessionRow
      session={session}
      currentSessionId={currentSessionId}
      editingSessionId={editingSessionId}
      path={session.workspace ?? ''}
      checkoutName={null}
      contextLabel={workspaceName(session.workspace ?? '')}
      showDetails={showDetails}
      mobileLongPressActions={mobileLongPressActions}
      {...stable}
    />
    </Fragment>
  )

  return (
    <div ref={listRef} className="relative space-y-1 px-1.5 pt-0.5">
      {draftWorkspace && (
        <div className="space-y-px">
          <DraftSessionRow label={workspaceName(draftWorkspace)} />
        </div>
      )}
      {all.isLoading && <SessionRowsSkeleton rows={5} />}
      {groups.length === 0 && !all.isLoading && !all.isError && !draftWorkspace && (
        // The icon sits in the status-mark slot, so the words line up with the titles.
        <EmptyState compact icon={MessageCircle} title="No sessions yet" className="px-1.5 py-1" />
      )}
      {groupBy === 'none'
        ? groups[0] && <div className="space-y-px">{groups[0].sessions.map(renderRow)}</div>
        : groups.map((group) => {
          const key = `${groupBy}:${group.id}`
          const collapsed = collapsedGroups.includes(key)
          const listId = `sidebar-group-${groupBy}-${group.id}`
          return (
            <section key={group.id} aria-label={group.label}>
              <div className="-mx-1.5">
                <SessionGroupHeader
                  label={group.label}
                  count={group.sessions.length}
                  collapsed={collapsed}
                  onToggle={() => toggleGroup(key)}
                  controls={listId}
                  tone={group.id === 'needs_input' ? 'warning' : 'subtle'}
                />
              </div>
              <Collapsible open={!collapsed}>
                <div id={listId} className="space-y-px">{group.sessions.map(renderRow)}</div>
              </Collapsible>
            </section>
          )
        })}
      {/* Under the working sessions, which come from their own request and may have loaded. */}
      {all.isError && sessions.length === 0 && (
        <LoadError
          message="Couldn't load sessions."
          retrying={all.isRefetching}
          onRetry={() => { void all.refetch() }}
          className="my-1"
        />
      )}
      {all.hasNextPage && (
        <ShowMoreRow loading={all.isFetchingNextPage} count={nextPageCount(all.data, SESSION_PAGE_SIZE)} onLoadMore={() => { void all.fetchNextPage() }} />
      )}
    </div>
  )
}
