import type { InfiniteData } from '@tanstack/react-query'
import { SESSION_ACTIVITIES } from '@/api/types'
import type { SessionActivity, SessionPageResponse, SessionResponse } from '@/api/types'

export type { SessionActivity }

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
  if (session.background_work === true) return 'waiting'
  return 'idle'
}

/**
 * Sessions waiting on the user, from ``useActiveSessionsQuery`` data.
 * Filtered here rather than trusted: an older server ignores ``active`` and
 * answers with a normal page of sessions.
 */
export function needsYouSessions(data: InfiniteData<SessionPageResponse> | undefined): SessionResponse[] {
  return listedSessions(data).filter((session) => sessionActivity(session) === 'needs_input')
}

/** How many active sessions are in each state, agents included: the Dashboard's own counts. */
export function activityCounts(data: InfiniteData<SessionPageResponse> | undefined): Record<Exclude<SessionActivity, 'idle'>, number> {
  const counts = { working: 0, needs_input: 0, waiting: 0 }
  for (const session of listedSessions(data)) {
    const activity = sessionActivity(session)
    if (activity !== 'idle') counts[activity] += 1
  }
  return counts
}

/**
 * The rows of the Needs you and Running lists, from active ``sessions``:
 * without agents, which show only under their lead (its agents chip and
 * fold). The server lists the lead of an agent at work itself, reading
 * ``waiting``. An agent never waits on the user: its turns refuse
 * questions, plan reviews and approvals (``Unattended::Delegate``).
 */
export function activeRows(sessions: readonly SessionResponse[]): { needsYou: SessionResponse[]; running: SessionResponse[] } {
  const leads = sessions.filter((session) => !session.parent_session_id)
  return {
    needsYou: leads.filter((session) => sessionActivity(session) === 'needs_input'),
    running: leads.filter(sessionWorking),
  }
}

/** ``activeRows`` of ``useActiveSessionsQuery`` data. */
export function activeRowsOf(data: InfiniteData<SessionPageResponse> | undefined) {
  return activeRows(listedSessions(data))
}

function listedSessions(data: InfiniteData<SessionPageResponse> | undefined): SessionResponse[] {
  return (data?.pages.flatMap((page) => page.data) ?? []).filter((session) => Boolean(session.workspace))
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
 * Whether any session, delegated ones included, is making model calls. A
 * session waiting on the user reports `running` too, but spends nothing.
 */
export function sessionsSpending(data: InfiniteData<SessionPageResponse> | undefined): boolean {
  return (data?.pages ?? []).some((page) => page.data.some(spending))
}

/**
 * Whether any session is at work: making model calls, or waiting on work it
 * started (a background command it waits for, a delegate). A server restart
 * cuts off both, so the server update asks first (``ServerUpdate``).
 */
export function sessionsAtWork(data: InfiniteData<SessionPageResponse> | undefined): boolean {
  return sessionsSpending(data) || (data?.pages ?? []).some((page) => page.data.some(sessionWorking))
}
