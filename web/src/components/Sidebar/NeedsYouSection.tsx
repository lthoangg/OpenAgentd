import type { SessionResponse } from '@/api/types'
import { activeRowsOf } from '@/lib/active-sessions'
import { useActiveSessionsQuery } from '@/queries/useSessionsQuery'
import { LeadSessionRow } from './LeadSessionRow'
import { useStableSessionHandlers, type SessionHandlers } from './SessionRow'
import { SidebarHeading } from './SidebarHeading'

/**
 * Sessions stopped on a question, from every workspace, above the tree, and
 * on the phone's Sessions screen the ones at work under them. A session is
 * listed here instead of in its workspace, so its row is the full one
 * (menu, rename, agents) and names the workspace. Part of the sidebar's one
 * scroller: no scroll area of its own.
 */
type SectionProps = SessionHandlers & {
  currentSessionId?: string
  editingSessionId?: string | null
  mobileLongPressActions?: boolean
  /** The phone's Sessions screen: rows in a card like its other lists, under a count. */
  page?: boolean
  workspaceName: (path: string) => string
}

export function NeedsYouSection(props: SectionProps) {
  // Why it waits (a plan, a question) is not in the session list, so the row does not guess.
  return <ActiveSection label="Needs you" sessions={activeRowsOf(useActiveSessionsQuery().data).needsYou} {...props} />
}

/** What an agent is doing is the first thing asked of it on a phone. */
export function RunningSection(props: SectionProps) {
  return <ActiveSection label="Running" sessions={activeRowsOf(useActiveSessionsQuery().data).running} {...props} />
}

function ActiveSection({ label, sessions, currentSessionId, editingSessionId = null, mobileLongPressActions = false, page = false, workspaceName, ...handlers }: SectionProps & {
  label: string
  sessions: SessionResponse[]
}) {
  const stable = useStableSessionHandlers(handlers)
  if (sessions.length === 0) return null
  return (
    <section aria-label={label} data-list-section="" className={page ? 'shrink-0 pb-3' : 'shrink-0 pb-2'}>
      {/* In the sidebar the rows are the count; a page's sections all have one. */}
      <SidebarHeading label={label} count={page ? sessions.length : undefined} />
      <ul className={page ? 'mx-2 space-y-px overflow-hidden rounded-surface bg-(--bg-card) p-0.5' : 'space-y-px px-2'}>
        {sessions.map((session) => (
          <li key={session.id}>
            <LeadSessionRow
              session={session}
              currentSessionId={currentSessionId}
              editingSessionId={editingSessionId}
              path={session.workspace ?? ''}
              checkoutName={null}
              contextLabel={workspaceName(session.workspace ?? '')}
              contextShown
              mobileLongPressActions={mobileLongPressActions}
              {...stable}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}
