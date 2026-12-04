import { ArrowUpRight } from 'lucide-react'

import type { TeamMember } from '@/api/types'
import { Chip } from '@/components/ui/chip'
import { listRowClass } from '@/components/ui/list-row'
import { cn } from '@/lib/utils'
import { requestOpenSession } from '@/utils/workspace-messages'
import { parseStartedAt, teamStatusView } from './teamStatus'
import { useElapsedClock } from './useElapsedClock'

export interface TeamRowProps {
  /** The agent's handle, e.g. ``agent#1`` (older sessions: ``explorer#1``). */
  handle: string
  /** Raw state from the roster or the call's result. */
  status?: string | null
  /** A turn runs in it now: the row reads Running whatever its state says. */
  running?: boolean
  /** Its own session, when known: the row then opens it. */
  sessionId?: string | null
  /** Where it runs. Empty or absent: the open session's own workspace. */
  workspace?: string | null
  /** When it started (epoch ms); with a running state, a live timer shows. */
  startedAt?: number | null
  className?: string
}

/** The row props for a roster member. */
export function teamRowProps(member: TeamMember): TeamRowProps {
  return {
    handle: member.handle,
    status: member.status,
    running: member.running,
    sessionId: member.session_id,
    workspace: member.workspace,
    startedAt: parseStartedAt(member.created_at),
  }
}

/** Opens a team member's session in the app, from anywhere in the transcript; it may run in another workspace. */
export function openTeamSession(sessionId: string, workspace?: string | null): void {
  requestOpenSession({ sessionId, workspace: workspace ?? '' })
}

/**
 * One agent a ``team`` call reached: handle, state in words (a chip), a live
 * elapsed timer while it runs. With a session id the whole row is a button
 * that opens the agent's session (28px, 36px on touch, like a sidebar row);
 * without one it is the same row, plain.
 */
export function TeamRow({ handle, status, running = false, sessionId, workspace, startedAt = null, className }: TeamRowProps) {
  const view = teamStatusView(status, { running })
  const elapsed = useElapsedClock(startedAt, view?.running === true)

  const body = (
    <>
      <span className="min-w-0 truncate font-mono font-medium text-(--color-text)">{handle}</span>
      {view && (
        <Chip tone={view.tone} spinner={view.spinner} dot={view.waiting} data-subagent-status={view.label}>
          {view.label}
        </Chip>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        {elapsed && (
          <span data-subagent-elapsed="" className="font-mono text-meta tabular-nums text-(--color-text-muted)">
            {elapsed}
          </span>
        )}
        {sessionId && <ArrowUpRight size={12} aria-hidden="true" className="text-(--color-text-muted)" />}
      </span>
    </>
  )

  if (!sessionId) {
    return (
      <div data-subagent-row="" className={cn('flex h-(--spacing-list-row) w-full min-w-0 items-center gap-1.5 px-1.5 text-xs', className)}>
        {body}
      </div>
    )
  }

  return (
    <button
      type="button"
      data-subagent-row=""
      aria-label={`Open ${handle} session${view ? `, ${view.label}` : ''}`}
      onClick={() => openTeamSession(sessionId, workspace)}
      className={cn(listRowClass(), 'cursor-pointer focus-visible:outline-2 focus-visible:outline-(--focus-ring)', className)}
    >
      {body}
    </button>
  )
}
