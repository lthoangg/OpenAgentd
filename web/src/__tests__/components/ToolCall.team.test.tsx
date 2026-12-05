import { describe, expect, it } from 'bun:test'
import { getToolDisplay } from '@/components/ToolCall/display'

describe('ToolCall team display', () => {
  /** Tools the app no longer has get the ordinary card: name, then the call as JSON. */
  it('shows a retired tool as an ordinary tool card', () => {
    const calls: [string, Record<string, unknown>][] = [
      ['team_spawn', { task: 'Find all auth files' }],
      ['team_send', { member_id: 'explorer#1', message: 'Please focus on JWT only' }],
      ['team_wait', { member_ids: ['explorer#1'] }],
      ['team_stop', { member_id: 'explorer#1' }],
      ['team_manage', { action: 'stop', member_id: 'explorer#1' }],
      ['send_to_lead', { message: 'Completed audit', end_turn: true }],
    ]
    for (const [name, args] of calls) {
      const display = getToolDisplay(name, JSON.stringify(args))
      expect(display.header).toBeNull()
      expect(display.headerTitle).toBeNull()
      expect(display.formattedArgs).toBe(JSON.stringify(args, null, 2))
    }
    expect(getToolDisplay('team_list', '{}').formattedArgs).toBeNull()
  })

  /** `ask_lead` is retired but listed in tools.json `retired`, so old sessions still show its question. */
  it('still shows the question of a retired ask_lead call', () => {
    const display = getToolDisplay('ask_lead', JSON.stringify({ question: 'Which auth method should I audit?' }))
    expect(display.headerTitle).toBe('Question for the parent agent: Which auth method should I audit?')
    expect(display.formattedArgs).toBe('Which auth method should I audit?')
  })

  it('says a send without a target starts a copy, a fork when asked, or names the target handle, and shows the message', () => {
    const copy = getToolDisplay('team', JSON.stringify({ message: 'Scan API files' }))
    expect(copy.headerTitle).toBe('start copy')
    expect(copy.formattedArgs).toBe('Scan API files')

    const fork = getToolDisplay('team', JSON.stringify({ message: 'Scan API files', fork: true }))
    expect(fork.headerTitle).toBe('start fork')
    expect(getToolDisplay('team', JSON.stringify({ message: 'x', fork: false })).headerTitle).toBe('start copy')

    // An old call named a profile; it is not shown any more.
    const old = getToolDisplay('team', JSON.stringify({ profile: 'explorer', message: 'Scan API files' }))
    expect(old.headerTitle).toBe('start copy')

    const target = getToolDisplay('team', JSON.stringify({ target: 'explorer#1', message: 'Use JWT' }))
    expect(target.headerTitle).toBe('send explorer#1')
    expect(target.formattedArgs).toBe('Use JWT')
  })

  it('reads the message from its old name, task', () => {
    const display = getToolDisplay('team', JSON.stringify({ task: 'Scan API files' }))
    expect(display.formattedArgs).toBe('Scan API files')
  })

  it('names the interrupt, stop, list and set_groups actions', () => {
    const interrupt = getToolDisplay('team', JSON.stringify({ action: 'interrupt', target: 'explorer#1', message: 'Only the API crate' }))
    expect(interrupt.headerTitle).toBe('interrupt explorer#1')
    expect(interrupt.formattedArgs).toBe('Only the API crate')

    const stop = getToolDisplay('team', JSON.stringify({ action: 'stop', target: 'explorer#1' }))
    expect(stop.headerTitle).toBe('stop explorer#1')
    expect(stop.formattedArgs).toBeNull()

    const list = getToolDisplay('team', JSON.stringify({ action: 'list' }))
    expect(list.headerTitle).toBe('list')
    expect(list.formattedArgs).toBeNull()

    const groups = getToolDisplay('team', JSON.stringify({ action: 'set_groups', workspace: '/r/api', join: ['web'] }))
    expect(groups.headerTitle).toBe('set_groups · in api')
    expect(JSON.parse(groups.formattedArgs ?? '')).toEqual({ join: ['web'] })
  })

  it('names the workspace and worktree a send goes to, and a reply that is not wanted', () => {
    expect(getToolDisplay('team', JSON.stringify({ workspace: 'infra', message: 'x' })).headerTitle).toBe('start copy · in infra')
    expect(getToolDisplay('team', JSON.stringify({ workspace: '/Users/me/src/infra', message: 'x' })).headerTitle).toBe('start copy · in infra')
    expect(getToolDisplay('team', JSON.stringify({ worktree: 'auth', message: 'x' })).headerTitle).toBe('start copy · worktree auth')
    expect(getToolDisplay('team', JSON.stringify({ workspace: 'app', worktree: 'main', message: 'x' })).headerTitle).toBe('start copy · in app · main workspace')
    expect(getToolDisplay('team', JSON.stringify({ message: 'x', fork: true, reply: false })).headerTitle).toBe('start fork · no reply')
    expect(getToolDisplay('team', JSON.stringify({ target: 'agent#1', message: 'x', reply: false })).headerTitle).toBe('send agent#1 · no reply')
    expect(getToolDisplay('team', JSON.stringify({ target: 'agent#1', message: 'x', reply: true })).headerTitle).toBe('send agent#1')
  })

  /** Old transcripts keep the former names; each renders as the current tool does. */
  it('renders renamed tools the same under their former and current names', () => {
    const pairs: [string, string, Record<string, unknown>][] = [
      ['delegate', 'team', { task: 'Scan API files' }],
      ['delegate', 'team', { action: 'stop', target: 'explorer#1' }],
      ['delegate', 'team', { action: 'list' }],
      ['send_to_workspace', 'team', { workspace: 'infra', message: 'Add a queue', reply: true }],
      ['workspace', 'team', { worktree: 'auth', message: 'Add a queue' }],
      ['workspace', 'team', { action: 'list', workspace: 'infra' }],
      ['schedule_task', 'schedule', { action: 'list' }],
      ['todo_manage', 'todo', { actions: [{ action: 'create', content: 'Ship it' }] }],
    ]
    for (const [former, current, args] of pairs) {
      const before = getToolDisplay(former, JSON.stringify(args))
      const after = getToolDisplay(current, JSON.stringify(args))
      expect(after.headerTitle).toBe(before.headerTitle)
      expect(after.formattedArgs).toEqual(before.formattedArgs)
      expect(after.headerTitle).not.toBeNull()
    }
  })
})
