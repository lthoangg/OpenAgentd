import type React from 'react'
import type { SessionResponse } from '@/api/types'
import { useCompactRelative } from '@/hooks/useCompactRelative'
import { activeRowsOf } from '@/lib/active-sessions'
import { useActiveSessionsQuery } from '@/queries/useSessionsQuery'
import { formatRelativeDate } from '@/utils/format'
import { CompactSessionRow } from './CompactSessionRow'
import { sessionActivityTime } from './helpers'
import { SidebarHeading } from './SidebarHeading'

/**
 * Sessions stopped on a question, from every workspace, above the tree. Part
 * of the sidebar's one scroller: no scroll area of its own.
 */
interface SectionProps {
  currentSessionId?: string
  /** The phone's Sessions screen: rows in a card like its other lists, the count in plain words. */
  page?: boolean
  workspaceName: (path: string) => string
  onSessionSelect: (session: SessionResponse, workspacePath: string, event?: React.MouseEvent) => void
}

/**
 * Where it waits and for how long ("demo · 5m"): its last message is the
 * question it stopped on. Why it waits (a plan, a question) is not in the
 * session list, so the row does not guess.
 */
function WaitingMeta({ session, workspaceName }: { session: SessionResponse; workspaceName: string }) {
  const since = sessionActivityTime(session)
  const age = useCompactRelative(since)
  return (
    <span
      data-needs-you-meta=""
      title={since ? `Waiting since ${formatRelativeDate(since)}` : undefined}
      className="flex max-w-[50%] shrink-0 items-baseline gap-2"
    >
      <span className="min-w-0 truncate font-mono phone:font-sans text-meta text-(--color-text-muted)">{workspaceName}</span>
      {/* The age in the tree rows' place and type, so the column lines up with theirs. */}
      {age && <span className="w-7 shrink-0 text-right text-meta tabular-nums text-(--color-text-muted)">{age}</span>}
    </span>
  )
}

/** The rows' list: a card on the phone's Sessions screen, the sidebar's plain list elsewhere. */
const listClass = (page: boolean) => (page ? 'mx-1.5 space-y-px overflow-hidden rounded-surface bg-(--bg-card) p-0.5' : 'space-y-px px-1.5')

export function NeedsYouSection({ currentSessionId, workspaceName, onSessionSelect, page = false }: SectionProps) {
  const sessions = activeRowsOf(useActiveSessionsQuery().data).needsYou
  if (sessions.length === 0) return null

  return (
    <section aria-label="Needs you" data-list-section="" className={page ? 'shrink-0 pb-3' : 'shrink-0 pb-1.5'}>
      {/* The sidebar's chip is its one waiting signal; a page's rows say it, the count is plain like Running's. */}
      <SidebarHeading label="Needs you" count={sessions.length} countLabel={`${sessions.length} waiting`} tone={page ? 'neutral' : 'warning'} />
      <ul className={listClass(page)}>
        {sessions.map((session) => (
          <li key={session.id}>
            <CompactSessionRow
              session={session}
              status="needs_input"
              isCurrent={session.id === currentSessionId}
              workspaceName={workspaceName(session.workspace ?? '')}
              meta={<WaitingMeta session={session} workspaceName={workspaceName(session.workspace ?? '')} />}
              onSelect={(event) => onSessionSelect(session, session.workspace ?? '', event)}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Sessions at work, from every workspace, under Needs you on the phone's
 * Sessions page: what an agent is doing is the first thing asked of it there.
 */
export function RunningSection({ currentSessionId, workspaceName, onSessionSelect, page = false }: SectionProps) {
  const sessions = activeRowsOf(useActiveSessionsQuery().data).running
  if (sessions.length === 0) return null

  return (
    <section aria-label="Running" data-list-section="" className={page ? 'shrink-0 pb-3' : 'shrink-0 pb-1.5'}>
      <SidebarHeading label="Running" count={sessions.length} countLabel={`${sessions.length} running`} />
      <ul className={listClass(page)}>
        {sessions.map((session) => (
          <li key={session.id}>
            <CompactSessionRow
              session={session}
              status="running"
              isCurrent={session.id === currentSessionId}
              workspaceName={workspaceName(session.workspace ?? '')}
              onSelect={(event) => onSessionSelect(session, session.workspace ?? '', event)}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}
