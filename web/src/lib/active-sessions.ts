import type { InfiniteData } from '@tanstack/react-query'
import { SESSION_ACTIVITIES } from '@/api/types'
import type { SessionActivity, SessionPageResponse, SessionResponse } from '@/api/types'

export { SESSION_ACTIVITIES, type SessionActivity }

/**
 * What ``session`` is doing: the server's ``activity`` (one state machine,
 * ``appv3/crates/agent/src/session_activity.rs``), or, from an older server
 * that does not send it, the same state read off its flags. Every list,
 * mark and count reads this, so they cannot disagree.
 */
export function sessionActivity(session: SessionResponse): SessionActivity {
  const sent = session.activity
  if (sent && (SESSION_ACTIVITIES as readonly string[]).includes(sent)) return sent
  if (session.needs_input === true) return 'needs_input'
  if (session.running === true) return 'working'
  if (session.background_work === true || (session.subagents ?? []).some(spending)) return 'waiting'
  return 'idle'
}

/**
 * Sessions waiting on the user, from ``useActiveSessionsQuery`` data.
 * Filtered here rather than trusted: an older server ignores ``active`` and
 * answers with a normal page of sessions.
 */
export function needsYouSessions(data: InfiniteData<SessionPageResponse> | undefined): SessionResponse[] {
  return topLevelSessions(data).filter((session) => sessionActivity(session) === 'needs_input')
}

/**
 * Sessions at work, from ``useActiveSessionsQuery`` data: a turn running, or
 * a session waiting on work it started (``waiting``). One waiting on the user is in Needs you.
 * One an agent started from another workspace stays under the session that
 * sent it (its ↗ list), so Running lists only the user's own sessions.
 */
export function runningSessions(data: InfiniteData<SessionPageResponse> | undefined): SessionResponse[] {
  return topLevelSessions(data).filter((session) => sessionWorking(session) && !startedByAgent(session))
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
 * Whether `session` is working: its own turn (`working`), or work it started
 * that will run it again (`waiting`: a background command it waits for, a
 * delegate, another workspace's reply). Its turn ends right after it hands
 * work over, so the turn alone would read idle. One stopped on a question
 * (`needs_input`) is not working.
 */
export function sessionWorking(session: SessionResponse): boolean {
  const activity = sessionActivity(session)
  return activity === 'working' || activity === 'waiting'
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

/**
 * Whether any session is at work: making model calls, or waiting on work it
 * started (a background command it waits for, a delegate). A server restart
 * cuts off both, so the server update asks first (``ServerUpdate``).
 */
export function sessionsAtWork(data: InfiniteData<SessionPageResponse> | undefined): boolean {
  return sessionsSpending(data) || (data?.pages ?? []).some((page) => page.data.some(sessionWorking))
}
