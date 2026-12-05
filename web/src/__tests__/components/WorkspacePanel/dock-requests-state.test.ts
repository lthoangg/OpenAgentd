import { describe, expect, it } from 'bun:test'
import {
  NO_DOCK_REQUEST,
  NO_DOCK_REQUESTS,
  dockRequestMachine,
  dockRequestsStep,
  pendingKey,
  pendingRequest,
  type DockRequestEvent,
  type DockRequestState,
  type DockRequests,
} from '@/components/WorkspacePanel/dock-requests-state'
import { IllegalTransition } from '@/utils/machine'

const STATES: DockRequestState[] = [NO_DOCK_REQUEST, { kind: 'pending', request: { key: 1 } }, { kind: 'delivered', request: { key: 1 } }]
const EVENTS: DockRequestEvent[] = [{ type: 'post', payload: {} }, { type: 'deliver', key: 1 }]

describe('dock request', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(dockRequestMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => dockRequestMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    // Nothing to deliver in none.
    expect(rejected).toBe(1)
  })

  it('keys each request one past the last of its slot, delivered or not', () => {
    let requests: DockRequests = dockRequestsStep(NO_DOCK_REQUESTS, { slot: 'view', type: 'post', payload: { view: 'plan' } })
    expect(pendingRequest(requests, 'view')).toEqual({ view: 'plan', key: 1 })
    requests = dockRequestsStep(requests, { slot: 'view', type: 'post', payload: { view: 'tasks' } })
    expect(pendingRequest(requests, 'view')).toEqual({ view: 'tasks', key: 2 })
    requests = dockRequestsStep(requests, { slot: 'view', type: 'deliver', key: 2 })
    requests = dockRequestsStep(requests, { slot: 'view', type: 'post', payload: { view: 'tasks' } })
    expect(pendingRequest(requests, 'view')).toEqual({ view: 'tasks', key: 3 })
  })

  it('keeps the slots apart', () => {
    let requests = dockRequestsStep(NO_DOCK_REQUESTS, { slot: 'view', type: 'post', payload: { view: 'plan' } })
    requests = dockRequestsStep(requests, { slot: 'terminalOpen', type: 'post', payload: {} })
    requests = dockRequestsStep(requests, { slot: 'view', type: 'deliver', key: 1 })
    expect(pendingRequest(requests, 'view')).toBeNull()
    expect(pendingKey(requests, 'terminalOpen')).toBe(1)
    expect(pendingKey(requests, 'launcherFocus')).toBe(0)
  })

  it('a delivered request is not offered again: a dock that mounts later does not replay it', () => {
    let requests = dockRequestsStep(NO_DOCK_REQUESTS, { slot: 'terminalRun', type: 'post', payload: { command: 'ls' } })
    expect(pendingRequest(requests, 'terminalRun')).toEqual({ command: 'ls', key: 1 })
    requests = dockRequestsStep(requests, { slot: 'terminalRun', type: 'deliver', key: 1 })
    expect(pendingRequest(requests, 'terminalRun')).toBeNull()
    // A duplicate acknowledgement changes nothing.
    expect(dockRequestsStep(requests, { slot: 'terminalRun', type: 'deliver', key: 1 })).toBe(requests)
  })

  it('an acknowledgement of a replaced request leaves the new one pending', () => {
    let requests = dockRequestsStep(NO_DOCK_REQUESTS, { slot: 'diff', type: 'post', payload: { path: 'a.ts' } })
    requests = dockRequestsStep(requests, { slot: 'diff', type: 'post', payload: { path: 'b.ts' } })
    const same = dockRequestsStep(requests, { slot: 'diff', type: 'deliver', key: 1 })
    expect(same).toBe(requests)
    expect(pendingRequest(same, 'diff')).toEqual({ path: 'b.ts', key: 2 })
  })
})
