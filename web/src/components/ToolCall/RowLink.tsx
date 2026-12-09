/**
 * RowLink — a tool row's own "open it" control (the agent a team call
 * reached, in its workspace or another), drawn inside the row line instead of on a
 * row of its own under it (user request: the old controls were bulky).
 *
 * The tool row is itself a button, so the control cannot be one inside it.
 * It comes in two parts: ``RowLinkChip`` is the drawn chip, in the row,
 * which a tap or click opens (and stops, so the row does not also unfold);
 * ``RowLinkButton`` is the real button, beside the row and visually hidden,
 * for keyboard and screen readers. Focusing it rings the chip (index.css).
 */
import type { ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'

import { Chip } from '@/components/ui/chip'
import { cn } from '@/lib/utils'
import type { TeamResult } from '@/utils/team-results'
import { openTeamSession } from './TeamRow'
import { teamStatusView } from './teamStatus'
import { useTeamRoster } from './useTeamRoster'

export function RowLinkChip({ onOpen, title, className, children }: {
  /** Absent: the chip only informs (a subagent whose session is not known yet). */
  onOpen?: () => void
  title?: string
  className?: string
  children: ReactNode
}) {
  return (
    <span
      aria-hidden="true"
      data-row-link=""
      title={title}
      onClick={onOpen ? (event) => { event.stopPropagation(); onOpen() } : undefined}
      className={cn(
        'relative inline-flex h-5 shrink-0 items-center gap-1 self-center rounded-xs px-1 text-meta text-(--color-text-2)',
        onOpen && 'touch-hit cursor-pointer transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) hover:text-(--color-text) active:bg-(--bg-key)',
        className,
      )}
    >
      {children}
      {onOpen && <ArrowUpRight size={12} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />}
    </span>
  )
}

export function RowLinkButton({ label, onOpen }: { label: string; onOpen: () => void }) {
  return (
    <button type="button" data-row-link-button="" aria-label={label} onClick={onOpen} className="sr-only">
      {label}
    </button>
  )
}

/**
 * Where the agent a ``team`` call reached is now: the live roster first (its
 * session, workspace and state), the call's own answer behind it (a new
 * session names both) for a result read before the roster loads.
 */
function useTeamTarget(result: TeamResult) {
  const member = useTeamRoster(true)?.find(result.handle, result.sessionId)
  const view = member ? teamStatusView(member.status, { running: member.running }) : null
  const sessionId = member?.session_id || result.sessionId || null
  const workspace = member?.workspace ?? result.workspace ?? ''
  const workspaceName = member?.workspace_name || result.workspaceName || null
  const handle = member?.handle ?? result.handle
  const label = view
    ? `Open ${handle} session, ${view.label}`
    : workspaceName ? `Open in ${workspaceName}` : `Open ${handle} session`
  return { view, sessionId, workspace, label, handle }
}

/**
 * The agent's state in words, in the team call's row; it opens the session.
 * No timer: the row keeps its room for the target, and the agent's own
 * session shows how long it has run. Before the roster knows its state, a
 * plain "Open" stands for it.
 */
export function TeamMemberChip({ result }: { result: TeamResult }) {
  const { view, sessionId, workspace, handle } = useTeamTarget(result)
  if (!view && !sessionId) return null
  return (
    <RowLinkChip
      onOpen={sessionId ? () => openTeamSession(sessionId, workspace) : undefined}
      title={sessionId ? `Open ${handle}'s session` : undefined}
    >
      {view ? (
        <Chip tone={view.tone} spinner={view.spinner} dot={view.waiting} data-subagent-status={view.label}>
          {view.label}
        </Chip>
      ) : (
        'Open'
      )}
    </RowLinkChip>
  )
}

export function TeamMemberButton({ result }: { result: TeamResult }) {
  const { sessionId, workspace, label } = useTeamTarget(result)
  if (!sessionId) return null
  return <RowLinkButton label={label} onOpen={() => openTeamSession(sessionId, workspace)} />
}
