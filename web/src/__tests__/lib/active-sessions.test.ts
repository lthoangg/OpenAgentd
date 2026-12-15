import { describe, expect, it } from 'bun:test'
import type { SessionResponse } from '@/api/types'
import { activeRows, needsYouSessions, runningSessions, sessionActivity, sessionWorking, sessionsAtWork, sessionsSpending } from '@/lib/active-sessions'

function session(overrides: Partial<SessionResponse>): SessionResponse {
  return { id: 's', title: null, agent_name: 'lead', created_at: null, updated_at: null, workspace: '/w', ...overrides }
}

describe('needsYouSessions', () => {
  it('keeps the sessions waiting on the user, delegated ones too', () => {
    const rows = [
      session({ id: 'ask', running: true, needs_input: true }),
      // An older server ignores ``active`` and sends a normal page.
      session({ id: 'busy', running: true }),
      session({ id: 'idle' }),
      session({ id: 'child', needs_input: true, parent_session_id: 'lead' }),
    ]

    const kept = needsYouSessions({ pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] })

    expect(kept.map((s) => s.id)).toEqual(['ask', 'child'])
  })

  it('is empty before the list loads', () => {
    expect(needsYouSessions(undefined)).toEqual([])
  })
})

describe('runningSessions', () => {
  it('keeps the sessions at work, delegated ones too, leaving the ones waiting on the user to Needs you', () => {
    const rows = [
      session({ id: 'busy', running: true }),
      session({ id: 'ask', running: true, needs_input: true }),
      session({ id: 'delegating', running: false, activity: 'waiting' }),
      session({ id: 'idle' }),
      session({ id: 'child', running: true, parent_session_id: 'lead' }),
    ]

    const kept = runningSessions({ pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] })

    expect(kept.map((s) => s.id)).toEqual(['busy', 'delegating', 'child'])
  })

  it('lists a session an agent started from another workspace like any other', () => {
    const rows = [
      session({ id: 'mine', running: true }),
      session({ id: 'sent', running: true, workspace: '/infra', sent_from: { session_id: 'mine', workspace: '/w' } }),
    ]
    const data = { pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] }

    expect(runningSessions(data).map((s) => s.id)).toEqual(['mine', 'sent'])
    const asking = [session({ id: 'sent', running: true, needs_input: true, sent_from: { session_id: 'mine', workspace: '/w' } })]
    expect(needsYouSessions({ pages: [{ data: asking, next_cursor: null, has_more: false }], pageParams: [null] }).map((s) => s.id)).toEqual(['sent'])
  })

  it('is empty before the list loads', () => {
    expect(runningSessions(undefined)).toEqual([])
  })
})

describe('activeRows', () => {
  it('lists leads only: an agent at work or asking shows under its lead, in neither list', () => {
    const rows = [
      session({ id: 'lead', running: false, activity: 'waiting' }),
      session({ id: 'agent', running: true, activity: 'working', parent_session_id: 'lead' }),
      session({ id: 'asking', activity: 'needs_input', parent_session_id: 'lead' }),
      session({ id: 'ask', activity: 'needs_input' }),
      session({ id: 'solo', running: true }),
    ]

    const { needsYou, running } = activeRows(rows)

    expect(needsYou.map((s) => s.id)).toEqual(['ask'])
    expect(running.map((s) => s.id)).toEqual(['lead', 'solo'])
  })
})

describe('sessionWorking', () => {
  it('counts a lead whose turn ended while a delegate still works', () => {
    expect(sessionWorking(session({ running: true }))).toBe(true)
    expect(sessionWorking(session({ running: false, activity: 'waiting' }))).toBe(true)
  })

  it('does not count a session that is idle or waits on the user', () => {
    expect(sessionWorking(session({ running: true, needs_input: true, activity: 'needs_input' }))).toBe(false)
    expect(sessionWorking(session({}))).toBe(false)
  })
})

describe('sessionsSpending', () => {
  const page = (rows: SessionResponse[]) => ({ pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] })

  it('counts a delegated session working under an idle lead', () => {
    const lead = session({ id: 'lead', running: false, activity: 'waiting' })
    expect(sessionsSpending(page([lead, session({ id: 'c', running: true, parent_session_id: 'lead' })]))).toBe(true)
  })

  it('does not count sessions waiting on the user or a lead', () => {
    const asking = session({ id: 'c', running: true, needs_input: true, parent_session_id: 'lead' })
    expect(sessionsSpending(page([session({ id: 'lead', running: true, needs_input: true }), asking]))).toBe(false)
  })
})

// The server's one state (`activity`) decides; the flags only stand in for it
// on an older server that does not send it.
describe('sessionActivity', () => {
  it("takes the server's activity over the flags", () => {
    // The final answer is in (not running), but it waits for a build.
    expect(sessionActivity(session({ running: false, activity: 'waiting' }))).toBe('waiting')
    // An idle compaction runs a turn, but the session stays idle.
    expect(sessionActivity(session({ running: true, activity: 'idle' }))).toBe('idle')
    expect(sessionActivity(session({ running: true, needs_input: true, activity: 'needs_input' }))).toBe('needs_input')
  })

  it('reads the flags from an older server', () => {
    expect(sessionActivity(session({ running: true, needs_input: true }))).toBe('needs_input')
    expect(sessionActivity(session({ running: true }))).toBe('working')
    expect(sessionActivity(session({ background_work: true }))).toBe('waiting')
    expect(sessionActivity(session({}))).toBe('idle')
  })

  it('counts a waiting session as working and lists it under Running', () => {
    const waiting = session({ id: 'build', running: false, activity: 'waiting' })
    const compacting = session({ id: 'compacting', running: true, activity: 'idle' })
    expect(sessionWorking(waiting)).toBe(true)
    expect(sessionWorking(compacting)).toBe(false)
    const data = { pages: [{ data: [waiting, compacting], next_cursor: null, has_more: false }], pageParams: [null] }
    expect(runningSessions(data).map((s) => s.id)).toEqual(['build'])
  })

  it('asks before a server restart while a session waits on a command, though it spends nothing', () => {
    const page = (rows: SessionResponse[]) => ({ pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] })
    const waiting = session({ running: false, activity: 'waiting' })
    expect(sessionsSpending(page([waiting]))).toBe(false)
    expect(sessionsAtWork(page([waiting]))).toBe(true)
    expect(sessionsAtWork(page([session({ activity: 'idle' })]))).toBe(false)
  })
})
