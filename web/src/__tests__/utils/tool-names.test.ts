import { describe, expect, it } from 'bun:test'
import { isAskHuman, isPlanSubmission, isUserGated, opensConfirmation } from '@/utils/tool-names'

describe('isAskHuman', () => {
  it('reads the question tool under its name and the one older sessions saved', () => {
    expect(isAskHuman('ask_human')).toBe(true)
    expect(isAskHuman('ask_user')).toBe(true)
    expect(isUserGated({ toolName: 'ask_user', toolArgs: '{}' })).toBe(true)
    expect(isAskHuman('ask')).toBe(false)
    expect(isAskHuman(undefined)).toBe(false)
  })
})

describe('isPlanSubmission', () => {
  it('recognises a plan call with submit, streaming or complete', () => {
    expect(isPlanSubmission('plan', '{"submit": true}')).toBe(true)
    expect(isPlanSubmission('plan', '{"action":"write","content":"# P","submit":true,"summ')).toBe(true)
    expect(isPlanSubmission('plan', '{"submit": "true"}')).toBe(true)
  })

  it('leaves plain saves and other tools alone, even when the plan text mentions submit', () => {
    expect(isPlanSubmission('plan', '{"action":"write","content":"# P"}')).toBe(false)
    expect(isPlanSubmission('plan', '{"submit": false}')).toBe(false)
    expect(isPlanSubmission('plan', '{"action":"write","content":"Call {\\"submit\\": true}"}')).toBe(false)
    expect(isPlanSubmission('plan', undefined)).toBe(false)
    expect(isPlanSubmission('ask_human', '{"submit": true}')).toBe(false)
    // The retired ``submit_plan`` tool is an unknown tool now.
    expect(isPlanSubmission('submit_plan', '{}')).toBe(false)
  })
})

describe('opensConfirmation', () => {
  it('matches the calls the server asks the user to confirm (appv3_agent::confirm::opens)', () => {
    expect(opensConfirmation('mcp', '{"action": "save", "server": "x"}')).toBe(true)
    expect(opensConfirmation('mcp', '{"action":"remove"}')).toBe(true)
    expect(opensConfirmation('team', '{"action": "set_groups"}')).toBe(true)
    expect(opensConfirmation('team', '{"action": "relocate_workspace"}')).toBe(true)
    expect(opensConfirmation('team', '{"action": "add_workspace"}')).toBe(true)
    expect(opensConfirmation('team', '{"action": "hide_workspace"}')).toBe(true)
    expect(opensConfirmation('mcp', '{"action": "save", "server": "exc')).toBe(true)
  })

  it('leaves other actions and tools alone', () => {
    expect(opensConfirmation('mcp', '{"action": "servers"}')).toBe(false)
    expect(opensConfirmation('mcp', '{"action": "call", "arguments": {"action": "save"}}')).toBe(false)
    expect(opensConfirmation('team', '{"action": "list"}')).toBe(false)
    expect(opensConfirmation('team', '{"action": "send"}')).toBe(false)
    expect(opensConfirmation('team', 'not json')).toBe(false)
    expect(opensConfirmation('shell', '{"action": "save"}')).toBe(false)
    expect(opensConfirmation('mcp', undefined)).toBe(false)
    // Former names of ``team`` are unknown tools now, and no name reaches the prototype.
    expect(opensConfirmation('workspace', '{"action": "set_groups"}')).toBe(false)
    expect(opensConfirmation('toString', '{"action": "save"}')).toBe(false)
  })
})
