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
  { kind: 'starting', from: 'probing' },
]
const EVENTS: AppBackendEvent[] = [
  { type: 'start' },
  { type: 'startFailed' },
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
      'probing/startFailed', 'probing/retry', 'probing/retried',
      'ready/start', 'ready/timedOut', 'ready/backendFailed', 'ready/retry',
      'unavailable/retried',
      'retrying/start', 'retrying/retry',
      'starting/start', 'starting/backendFailed', 'starting/retry', 'starting/retried',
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

  it('one start at a time; a failed start goes back, and the deadline still holds', () => {
    const starting = run([{ type: 'start' }])
    expect(appBackendMachine.can(starting, { type: 'start' })).toBe(false)
    expect(run([{ type: 'startFailed' }], starting)).toBe(APP_BACKEND_PROBING)
    expect(run([{ type: 'timedOut' }], starting)).toEqual({ kind: 'unavailable', failed: false, message: null })
    expect(run([{ type: 'start' }, { type: 'startFailed' }], STATES[2]).kind).toBe('unavailable')
    expect(run([{ type: 'timedOut' }, { type: 'ready' }], starting).kind).toBe('ready')
  })

  it('keeps the running app when a later backend-ready cannot be applied', () => {
    const running: AppBackend = { kind: 'ready' }
    expect(appBackendMachine.transition(running, { type: 'applyFailed' })).toBe(running)
  })
})
