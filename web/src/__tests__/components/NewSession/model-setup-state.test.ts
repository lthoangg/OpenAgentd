import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  CHECKING,
  modelSetupMachine,
  pendingOf,
  SETUP_IDLE,
  setupError,
  type ModelSetup,
  type ModelSetupEvent,
} from '@/components/NewSession/model-setup-state'

const step = modelSetupMachine.transition
const failure = { sentence: 'No', raw: null }

describe('model setup', () => {
  it('rejects every move the table does not list: one request at a time', () => {
    const listed = new Set(modelSetupMachine.moves().map(([s, e]) => `${s}/${e}`))
    const states: ModelSetup[] = [SETUP_IDLE, { kind: 'busy', pending: 'openai', stillOff: false }]
    const events: ModelSetupEvent[] = [
      { type: 'use', providerId: 'p' },
      { type: 'connect', providerId: 'p' },
      { type: 'check' },
      { type: 'done' },
      { type: 'still_off' },
      { type: 'failed', error: failure },
      { type: 'pick' },
    ]
    for (const state of states) {
      for (const event of events) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => step(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('keeps "still off" until the next Check again, and a failure until the next request or pick', () => {
    const off = step(step(SETUP_IDLE, { type: 'check' }), { type: 'still_off' })
    expect(off.stillOff).toBe(true)
    const using = step(off, { type: 'use', providerId: 'p' })
    expect(pendingOf(using)).toBe('p')
    const failed = step(using, { type: 'failed', error: failure })
    expect(failed).toEqual({ kind: 'idle', error: failure, stillOff: true })
    expect(setupError(step(failed, { type: 'pick' }))).toBeNull()
    expect(pendingOf(step(failed, { type: 'check' }))).toBe(CHECKING)
    expect(step(failed, { type: 'check' }).stillOff).toBe(false)
  })
})
