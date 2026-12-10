import { describe, expect, it } from 'bun:test'
import { getToolDisplay } from '@/components/ToolCall/display'

describe('ToolCall team display', () => {
  /** Tools the app no longer has, under any former name, get the ordinary card: name, then the call as JSON. */
  it('shows a retired tool as an ordinary tool card', () => {
    const calls: [string, Record<string, unknown>][] = [
      ['team_spawn', { task: 'Find all auth files' }],
      ['team_send', { member_id: 'explorer#1', message: 'Please focus on JWT only' }],
      ['team_wait', { member_ids: ['explorer#1'] }],
      ['team_stop', { member_id: 'explorer#1' }],
      ['team_manage', { action: 'stop', member_id: 'explorer#1' }],
      ['send_to_lead', { message: 'Completed audit', end_turn: true }],
      ['ask_lead', { question: 'Which auth method should I audit?' }],
      ['delegate', { task: 'Scan API files' }],
      ['send_to_workspace', { workspace: 'infra', message: 'Add a queue' }],
      ['schedule_task', { action: 'list' }],
    ]
    for (const [name, args] of calls) {
      const display = getToolDisplay(name, JSON.stringify(args))
      expect(display.header).toBeNull()
      expect(display.headerTitle).toBeNull()
      expect(display.formattedArgs).toBe(JSON.stringify(args, null, 2))
    }
    expect(getToolDisplay('team_list', '{}').formattedArgs).toBeNull()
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

  it('names the workspace a sidebar change is for, and where a relocate goes', () => {
    const relocate = getToolDisplay('team', JSON.stringify({ action: 'relocate_workspace', workspace: 'agentd', folder: '/Users/me/code/openagentd' }))
    expect(relocate.headerTitle).toBe('relocate agentd → openagentd')
    expect(JSON.parse(relocate.formattedArgs ?? '')).toEqual({ workspace: 'agentd', folder: '/Users/me/code/openagentd' })
    expect(getToolDisplay('team', JSON.stringify({ action: 'add_workspace', workspace: '/Users/me/code/docs' })).headerTitle).toBe('add workspace docs')
    expect(getToolDisplay('team', JSON.stringify({ action: 'hide_workspace', workspace: 'docs' })).headerTitle).toBe('hide workspace docs')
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
})
