import { describe, expect, test } from 'bun:test'
import { parseTeamResult } from '@/utils/team-results'

const SID = '01a00000-0000-7000-8000-000000000001'

describe('parseTeamResult', () => {
  test('reads a new session with where it runs and the worktree it made', () => {
    expect(
      parseTeamResult(`agent#2 started in 'auth' (/r/app/.oad/worktrees/auth), session ${SID}. Created worktree 'auth' on branch oad/auth. Its answer arrives as a message.`),
    ).toEqual({ kind: 'started', handle: 'agent#2', workspaceName: 'auth', workspace: '/r/app/.oad/worktrees/auth', sessionId: SID, createdWorktree: { name: 'auth', branch: 'oad/auth' } })
    // Handles from before agent profiles were removed still read.
    expect(parseTeamResult(`explorer#1 started in 'app' (/r/app), session ${SID}. Its answer arrives as a message.`)?.handle).toBe('explorer#1')
  })

  test('reads follow-ups, interrupts and stops by handle', () => {
    expect(parseTeamResult('Message delivered to agent#1; it is working on it.')).toEqual({ kind: 'delivered', handle: 'agent#1' })
    expect(parseTeamResult(`Message delivered to agent#1 (session ${SID}).`)).toEqual({ kind: 'delivered', handle: 'agent#1', sessionId: SID })
    expect(parseTeamResult('Message delivered to explorer#1; it is working on it.')).toEqual({ kind: 'delivered', handle: 'explorer#1' })
    expect(parseTeamResult('worker#3 is busy: it reads your message before its next step.')?.kind).toBe('busy')
    expect(parseTeamResult('worker#3 was interrupted and is now working on your message.')?.kind).toBe('interrupted')
    expect(parseTeamResult('worker#3 stopped. It sends no report.')?.kind).toBe('stopped')
    expect(parseTeamResult('worker#3 owed you nothing, so there was nothing to stop (done).')?.kind).toBe('owed_nothing')
  })

  test('names nobody for an error, the roster or a card answer', () => {
    expect(parseTeamResult("Error: No agent called 'worker#9' works for this session.")).toBeNull()
    expect(parseTeamResult("Your team (handle in workspace: status):\n- agent#1 in 'web': working; session x")).toBeNull()
    expect(parseTeamResult("Your team (handle (profile) in workspace: status):\n- explorer#1 (explorer) in 'web': working; session x")).toBeNull()
    expect(parseTeamResult("The user applied the change. 'openagentd' is now in group x.")).toBeNull()
    expect(parseTeamResult('')).toBeNull()
  })

  test('still reads answers stored before workspace and team merged', () => {
    expect(parseTeamResult("Subagent 'explorer#1' dispatched. Its deliverable arrives as a message.")).toEqual({ kind: 'started', handle: 'explorer#1' })
    expect(parseTeamResult("Message delivered to subagent 'worker#4'. It is working.")).toEqual({ kind: 'delivered', handle: 'worker#4' })
    expect(parseTeamResult(`Sent to 'web' (/r/web) — new session ${SID} started.`)).toEqual({ kind: 'started', handle: 'web', workspaceName: 'web', workspace: '/r/web', sessionId: SID })
  })
})
