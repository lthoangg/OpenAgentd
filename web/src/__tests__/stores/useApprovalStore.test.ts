import { beforeEach, describe, expect, it } from 'bun:test'
import { cardOf, useApprovalStore } from '@/stores/useApprovalStore'
import { permissionLabel } from '@/components/ToolCall/approvalStatus'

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

beforeEach(() => useApprovalStore.setState({ open: {} }))

describe('useApprovalStore', () => {
  it('opens the card of a session and keeps one per session', () => {
    useApprovalStore.getState().requested(requested())
    useApprovalStore.getState().requested(requested({ waiting: 0 }))
    const open = useApprovalStore.getState().open
    expect(Object.keys(open)).toEqual(['s1'])
    expect(open.s1.waiting).toBe(0)
    expect(open.s1.reasons).toEqual([{ kind: 'rule', rule: 'shell: ask' }, { kind: 'plugin', plugin: 'p', reason: null }])
  })

  it('closes only the card the resolution names', () => {
    useApprovalStore.getState().requested(requested({ approval_id: 'a2', tool_call_id: 'c2' }))
    useApprovalStore.getState().resolved({ approval_id: 'a1', session_id: 's1', tool_call_id: 'c1', outcome: 'allowed' })
    expect(useApprovalStore.getState().open.s1.approvalId).toBe('a2')
    useApprovalStore.getState().resolved({ approval_id: 'a2', session_id: 's1', tool_call_id: 'c2', outcome: 'always_allowed' })
    expect(useApprovalStore.getState().open.s1).toBeUndefined()
  })

  it('a turn that ends takes its card away', () => {
    useApprovalStore.getState().requested(requested())
    useApprovalStore.getState().turnEnded('s1')
    expect(useApprovalStore.getState().open.s1).toBeUndefined()
  })

  it('ignores a payload without ids', () => {
    expect(cardOf({ approval_id: 'a1' })).toBeNull()
  })
})

describe('permissionLabel', () => {
  it('names what the permission gate did', () => {
    expect(permissionLabel('denied_rule')?.text).toBe('Denied by your rule')
    expect(permissionLabel('denied_user')?.text).toBe('Denied by you')
    expect(permissionLabel('refused_unattended')?.text).toBe('Not run · nobody to approve')
    expect(permissionLabel('superseded')?.text).toBe('Not run · you sent a message')
    expect(permissionLabel('allowed_once')?.text).toBe('Allowed once')
    expect(permissionLabel('always_allowed')?.text).toBe('Allowed · rule added')
    expect(permissionLabel('something_new')).toBeNull()
    expect(permissionLabel(undefined)).toBeNull()
  })
})
