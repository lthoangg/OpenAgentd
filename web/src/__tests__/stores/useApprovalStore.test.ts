import { beforeEach, describe, expect, it } from 'bun:test'
import { cardOf, useApprovalStore } from '@/stores/useApprovalStore'
import { refusalLabel } from '@/components/ToolCall/approvalStatus'

const requested = (over: Record<string, unknown> = {}) => ({
  type: 'approval_requested',
  approval_id: 'a1',
  session_id: 's1',
  tool_call_id: 'c1',
  in_script: false,
  agent: 'code',
  tool: 'shell',
  subject: 'git push',
  arguments: { command: 'git push' },
  reasons: [{ kind: 'rule', rule: 'shell: ask' }, { kind: 'plugin', plugin: 'p', reason: null }, { kind: 'odd' }],
  always_rule: 'shell: git push *',
  waiting: 1,
  ...over,
})

beforeEach(() => useApprovalStore.setState({ open: {}, outcomes: {} }))

describe('useApprovalStore', () => {
  it('opens the card of a session and keeps one per session', () => {
    useApprovalStore.getState().requested(requested())
    useApprovalStore.getState().requested(requested({ waiting: 0 }))
    const open = useApprovalStore.getState().open
    expect(Object.keys(open)).toEqual(['s1'])
    expect(open.s1.waiting).toBe(0)
    expect(open.s1.reasons).toEqual([{ kind: 'rule', rule: 'shell: ask' }, { kind: 'plugin', plugin: 'p', reason: null }])
  })

  it('closes only the card the resolution names, and records its outcome', () => {
    useApprovalStore.getState().requested(requested({ approval_id: 'a2', tool_call_id: 'c2' }))
    useApprovalStore.getState().resolved({ approval_id: 'a1', session_id: 's1', tool_call_id: 'c1', outcome: 'allowed' })
    expect(useApprovalStore.getState().open.s1.approvalId).toBe('a2')
    useApprovalStore.getState().resolved({ approval_id: 'a2', session_id: 's1', tool_call_id: 'c2', outcome: 'always_allowed', rule: 'shell: git push *' })
    expect(useApprovalStore.getState().open.s1).toBeUndefined()
    expect(useApprovalStore.getState().outcomes.c2).toEqual({ outcome: 'always_allowed', rule: 'shell: git push *', ruleError: null })
  })

  it('a call inside a script leaves the script row without an outcome', () => {
    useApprovalStore.getState().requested(requested({ tool_call_id: 's9', in_script: true }))
    useApprovalStore.getState().resolved({ approval_id: 'a1', session_id: 's1', tool_call_id: 's9', outcome: 'allowed' })
    expect(useApprovalStore.getState().outcomes.s9).toBeUndefined()
  })

  it('ignores a payload without ids', () => {
    expect(cardOf({ approval_id: 'a1' })).toBeNull()
  })
})

describe('refusalLabel', () => {
  it('reads why the gate stopped a call from its result', () => {
    expect(refusalLabel('Error: Denied by the user\'s permission rule "shell: deny" (Settings → Permissions).')?.text).toBe('Denied by your rule')
    expect(refusalLabel('Error: The user denied this call. They said: no')?.text).toBe('Denied by you')
    expect(refusalLabel('Error: Not run: the user\'s permission rules ask before "x", and nobody…')?.text).toBe('Not run · nobody to approve')
    expect(refusalLabel('Not run: the user sent a new message instead of answering.')?.text).toBe('Not run · you sent a message')
    expect(refusalLabel('alpha')).toBeNull()
    expect(refusalLabel(undefined)).toBeNull()
  })
})
