import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import { DIRECT_IDLE, directSessionsMachine as m, type DirectSessions, type DirectSessionsEvent } from '@/components/network-access/direct-sessions-state'

const on = { on: true, port: 4181 }
const run = (events: DirectSessionsEvent[], from: DirectSessions = DIRECT_IDLE) => events.reduce((s, e) => m.transition(s, e), from)

describe('direct sessions', () => {
  it('a passing failure offers Retry; only a missing route hides the row', () => {
    expect(run([{ type: 'load' }, { type: 'loadFailed', missing: false, message: 'busy' }])).toEqual({ kind: 'failed', message: 'busy' })
    expect(run([{ type: 'load' }, { type: 'loadFailed', missing: true, message: '' }]).kind).toBe('unsupported')
    const retried = run([{ type: 'load' }, { type: 'loadFailed', missing: false, message: 'busy' }, { type: 'load' }, { type: 'loaded', setting: on }])
    expect(retried).toEqual({ kind: 'ready', setting: on, error: null })
  })

  it('a failed save keeps the setting and says why', () => {
    const ready = run([{ type: 'load' }, { type: 'loaded', setting: on }])
    expect(run([{ type: 'toggle' }, { type: 'saveFailed', message: 'no' }], ready)).toEqual({ kind: 'ready', setting: on, error: 'no' })
  })

  it('forgets the last server, and drops its late answers', () => {
    const ready = run([{ type: 'load' }, { type: 'loaded', setting: on }])
    const lost = run([{ type: 'toggle' }, { type: 'serverLost' }], ready)
    expect(lost).toBe(DIRECT_IDLE)
    expect(m.transition(lost, { type: 'saved', setting: on })).toBe(DIRECT_IDLE)
  })

  it('refuses a second toggle while one saves, and a toggle before the setting is read', () => {
    const saving = run([{ type: 'load' }, { type: 'loaded', setting: on }, { type: 'toggle' }])
    expect(() => m.transition(saving, { type: 'toggle' })).toThrow(IllegalTransition)
    expect(() => m.transition(DIRECT_IDLE, { type: 'toggle' })).toThrow(IllegalTransition)
  })
})
