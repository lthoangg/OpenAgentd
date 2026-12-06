import { describe, expect, it } from 'bun:test'
import type { SessionResponse } from '@/api/types'
import { needsYouSessions, runningSessions, sessionActivity, sessionWorking, sessionsAtWork, sessionsSpending } from '@/lib/active-sessions'

function session(overrides: Partial<SessionResponse>): SessionResponse {
  return { id: 's', title: null, agent_name: 'lead', created_at: null, updated_at: null, workspace: '/w', ...overrides }
}

describe('needsYouSessions', () => {
  it('keeps only top-level sessions waiting on the user', () => {
    const rows = [
      session({ id: 'ask', running: true, needs_input: true }),
      // An older server ignores ``active`` and sends a normal page.
      session({ id: 'busy', running: true }),
      session({ id: 'idle' }),
      session({ id: 'child', needs_input: true, parent_session_id: 'lead' }),
    ]

    const kept = needsYouSessions({ pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] })

    expect(kept.map((s) => s.id)).toEqual(['ask'])
  })

  it('is empty before the list loads', () => {
    expect(needsYouSessions(undefined)).toEqual([])
  })
})

describe('runningSessions', () => {
  it('keeps top-level sessions at work, leaving the ones waiting on the user to Needs you', () => {
    const rows = [
      session({ id: 'busy', running: true }),
      session({ id: 'ask', running: true, needs_input: true }),
      session({ id: 'delegating', running: false, subagents: [session({ id: 'sub', running: true })] }),
      session({ id: 'idle' }),
      session({ id: 'child', running: true, parent_session_id: 'lead' }),
    ]

    const kept = runningSessions({ pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] })

    expect(kept.map((s) => s.id)).toEqual(['busy', 'delegating'])
  })

  it('leaves out a session an agent started from another workspace', () => {
    const rows = [
      session({ id: 'mine', running: true }),
      session({ id: 'sent', running: true, workspace: '/infra', sent_from: { session_id: 'mine', workspace: '/w' } }),
    ]
    const data = { pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] }

    expect(runningSessions(data).map((s) => s.id)).toEqual(['mine'])
    // Waiting on the user, it still shows under Needs you.
    const asking = [session({ id: 'sent', running: true, needs_input: true, sent_from: { session_id: 'mine', workspace: '/w' } })]
    expect(needsYouSessions({ pages: [{ data: asking, next_cursor: null, has_more: false }], pageParams: [null] }).map((s) => s.id)).toEqual(['sent'])
  })

  it('is empty before the list loads', () => {
    expect(runningSessions(undefined)).toEqual([])
  })
})

describe('sessionWorking', () => {
  it('counts a lead whose turn ended while a subagent still works', () => {
    expect(sessionWorking(session({ running: true }))).toBe(true)
    expect(sessionWorking(session({ running: false, subagents: [session({ id: 'c', running: true })] }))).toBe(true)
  })

  it('does not count subagents that finished or wait on their lead', () => {
    const done = session({ id: 'done', running: false })
    const asking = session({ id: 'asking', running: true, needs_input: true })
    expect(sessionWorking(session({ running: false, subagents: [done, asking] }))).toBe(false)
    expect(sessionWorking(session({}))).toBe(false)
  })
})

describe('sessionsSpending', () => {
  const page = (rows: SessionResponse[]) => ({ pages: [{ data: rows, next_cursor: null, has_more: false }], pageParams: [null] })

  it('counts a subagent working under an idle lead', () => {
    expect(sessionsSpending(page([session({ running: false, subagents: [session({ id: 'c', running: true })] })]))).toBe(true)
  })

  it('does not count sessions waiting on the user or a lead', () => {
    const asking = session({ id: 'c', running: true, needs_input: true })
    expect(sessionsSpending(page([session({ running: true, needs_input: true, subagents: [asking] })]))).toBe(false)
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
    expect(sessionActivity(session({ subagents: [session({ id: 'c', running: true })] }))).toBe('waiting')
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
