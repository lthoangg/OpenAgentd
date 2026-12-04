import type { InfiniteData } from '@tanstack/react-query'
import type { SessionPageResponse, SessionResponse } from '@/api/types'

/**
 * Sessions waiting on the user, from ``useActiveSessionsQuery`` data.
 * Filtered here rather than trusted: an older server ignores ``active`` and
 * answers with a normal page of sessions.
 */
export function needsYouSessions(data: InfiniteData<SessionPageResponse> | undefined): SessionResponse[] {
  return topLevelSessions(data).filter((session) => session.needs_input === true)
}

/**
 * Sessions at work, from ``useActiveSessionsQuery`` data: a turn running, or
 * a session whose delegated sessions still work. One waiting on the user is in Needs you.
 * One an agent started from another workspace stays under the session that
 * sent it (its ↗ list), so Running lists only the user's own sessions.
 */
export function runningSessions(data: InfiniteData<SessionPageResponse> | undefined): SessionResponse[] {
  return topLevelSessions(data).filter((session) => session.needs_input !== true && sessionWorking(session) && !startedByAgent(session))
}

/** Whether an agent's ``workspace`` send in another workspace started this session. */
export function startedByAgent(session: SessionResponse): boolean {
  const sender = session.sent_from?.session_id
  return Boolean(sender && sender !== session.id)
}

function topLevelSessions(data: InfiniteData<SessionPageResponse> | undefined): SessionResponse[] {
  return (data?.pages.flatMap((page) => page.data) ?? []).filter(
    (session) => !session.parent_session_id && Boolean(session.workspace),
  )
}

/**
 * Whether `session` is working: its own turn, or a delegated session's. A
 * sender's turn ends right after it hands work over, so its row alone reads
 * idle while the sessions it started work and their replies are still to run
 * it again. One stopped on a question (`needs_input`) is not working.
 */
export function sessionWorking(session: SessionResponse): boolean {
  return session.running === true || (session.subagents ?? []).some(spending)
}

/** A turn making model calls: running, and not stopped on a question. */
function spending(session: SessionResponse): boolean {
  return session.running === true && session.needs_input !== true
}

/**
 * Whether any session, subagents included, is making model calls. A session
 * waiting on the user reports `running` too, but spends nothing. Subagents
 * come nested in their lead's row.
 */
export function sessionsSpending(data: InfiniteData<SessionPageResponse> | undefined): boolean {
  return (data?.pages ?? []).some((page) => page.data.some((s) => spending(s) || (s.subagents ?? []).some(spending)))
}
