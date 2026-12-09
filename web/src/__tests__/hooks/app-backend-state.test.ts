import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  APP_BACKEND_PROBING,
  appBackendMachine,
  backendFailed,
  backendFailureMessage,
  isBackendUnavailable,
  type AppBackend,
  type AppBackendEvent,
} from '@/hooks/app-backend-state'

const STATES: AppBackend[] = [
  APP_BACKEND_PROBING,
  { kind: 'ready' },
  { kind: 'unavailable', failed: true, message: 'spawn failed' },
  { kind: 'retrying', failed: true, message: 'spawn failed' },
]
const EVENTS: AppBackendEvent[] = [
  { type: 'ready' },
  { type: 'timedOut' },
  { type: 'backendFailed' },
  { type: 'shellError', message: 'm' },
  { type: 'applyFailed' },
  { type: 'retry' },
  { type: 'retried' },
]
const run = (events: AppBackendEvent[], from: AppBackend = APP_BACKEND_PROBING) => events.reduce(appBackendMachine.transition, from)

describe('app backend', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(appBackendMachine.moves().map(([s, e]) => `${s}/${e}`))
    const rejected: string[] = []
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => appBackendMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected.push(`${state.kind}/${event.type}`)
      }
    }
    expect(rejected).toEqual([
      'probing/retry', 'probing/retried',
      'ready/timedOut', 'ready/backendFailed', 'ready/retry',
      'unavailable/retried',
      'retrying/retry',
    ])
  })

  it('a slow start is unavailable but not failed; a shell error is failed, with its message', () => {
    const slow = run([{ type: 'timedOut' }])
    expect([isBackendUnavailable(slow), backendFailed(slow), backendFailureMessage(slow)]).toEqual([true, false, null])
    const failed = run([{ type: 'shellError', message: 'spawn failed' }])
    expect([isBackendUnavailable(failed), backendFailed(failed), backendFailureMessage(failed)]).toEqual([true, true, 'spawn failed'])
  })

  it('drops the running app to the recovery screen when its server dies', () => {
    expect(run([{ type: 'ready' }, { type: 'shellError', message: 'died' }])).toEqual({ kind: 'unavailable', failed: true, message: 'died' })
  })

  it('keeps the recovery screen while retrying, then probes from the start', () => {
    const retrying = run([{ type: 'retry' }], STATES[2])
    expect([isBackendUnavailable(retrying), backendFailed(retrying)]).toEqual([true, true])
    expect(run([{ type: 'retried' }], retrying)).toBe(APP_BACKEND_PROBING)
  })

  it('keeps the running app when a later backend-ready cannot be applied', () => {
    const running: AppBackend = { kind: 'ready' }
    expect(appBackendMachine.transition(running, { type: 'applyFailed' })).toBe(running)
  })
})
