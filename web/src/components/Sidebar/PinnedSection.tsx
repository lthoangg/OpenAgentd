import { useId, useRef } from 'react'
import { useFlipReorder } from '@/hooks/useFlipReorder'
import { usePinnedSessionsQuery } from '@/queries/useSessionsQuery'
import { useSidebarViewStore } from '@/stores/useSidebarViewStore'
import { SidebarHeading } from './SidebarHeading'
import { Collapsible } from '@/components/ui/collapsible'
import { LeadSessionRow } from './LeadSessionRow'
import { useStableSessionHandlers, type SessionHandlers } from './SessionRow'

/**
 * Pinned sessions from every workspace, above Needs you and the session
 * list, each with the name of the workspace it lives in. Not there at all
 * until something is pinned. A pinned lead folds its agents under it, as in
 * the session list. Part of the sidebar's one scroller.
 */
export function PinnedSection({
  currentSessionId,
  workspaceName,
  elsewhereIds,
  editingSessionId = null,
  showDetails = true,
  mobileLongPressActions = false,
  ...handlers
}: SessionHandlers & {
  currentSessionId?: string
  workspaceName: (path: string) => string
  /** Sessions in Needs you or Running, which list them instead. */
  elsewhereIds?: ReadonlySet<string>
  editingSessionId?: string | null
  showDetails?: boolean
  mobileLongPressActions?: boolean
}) {
  const { data } = usePinnedSessionsQuery()
  const collapsed = useSidebarViewStore((s) => s.pinnedCollapsed)
  const setCollapsed = useSidebarViewStore((s) => s.setPinnedCollapsed)
  const stable = useStableSessionHandlers(handlers)
  const listId = useId()
  const sessions = (data?.pages.flatMap((page) => page.data) ?? []).filter((session) => !elsewhereIds?.has(session.id))
  // The section folds in with the first pin and out with the last, instead
  // of pushing the list below it in one frame; while it folds out it keeps
  // showing the row that was just unpinned.
  const lastShownRef = useRef(sessions)
  if (sessions.length > 0) lastShownRef.current = sessions
  const shown = sessions.length > 0 ? sessions : lastShownRef.current
  // Pinning and unpinning slide the other pins (new ones fade in).
  const listRef = useRef<HTMLDivElement>(null)
  useFlipReorder(listRef)

  if (shown.length === 0) return null
  return (
    <Collapsible open={sessions.length > 0}>
    <section aria-label="Pinned" data-list-section="" className="shrink-0 pb-2">
      <SidebarHeading
        label="Pinned"
        count={shown.length}
        collapsed={collapsed}
        onToggle={() => setCollapsed(!collapsed)}
        controls={listId}
      />
      <Collapsible open={!collapsed}>
        <div ref={listRef} id={listId} className="relative space-y-px px-2">
          {shown.map((session) => (
            <LeadSessionRow
              key={session.id}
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
          ))}
        </div>
      </Collapsible>
    </section>
    </Collapsible>
  )
}
