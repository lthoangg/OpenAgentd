import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  CONNECTION_IDLE,
  connectionSwitchMachine,
  connectionSwitchStep,
  type ConnectionSwitch,
  type ConnectionSwitchEvent,
} from '@/components/connection-switch-state'

const STATES: ConnectionSwitch[] = [CONNECTION_IDLE, { kind: 'starting' }, { kind: 'picking' }]
const EVENTS: ConnectionSwitchEvent[] = ['start', 'started', 'start_cancelled', 'start_failed', 'pick', 'close'].map(
  (type) => ({ type }) as ConnectionSwitchEvent,
)
const run = (events: ConnectionSwitchEvent['type'][]) => events.reduce((s, type) => connectionSwitchStep(s, { type } as ConnectionSwitchEvent), CONNECTION_IDLE)

describe('connection switch', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(connectionSwitchMachine.moves().map(([s, e]) => `${s}/${e}`))
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => connectionSwitchStep(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('opens the picker when a start fails, and not when it is cancelled', () => {
    expect(run(['start', 'start_failed']).kind).toBe('picking')
    expect(run(['start', 'start_cancelled']).kind).toBe('idle')
    expect(run(['start', 'started']).kind).toBe('idle')
  })

  it('keeps the picker up when a start answers under it', () => {
    expect(run(['start', 'pick', 'start_failed']).kind).toBe('picking')
    expect(run(['start', 'pick', 'started']).kind).toBe('picking')
    // A second start while one runs is not a move: the button is off.
    expect(connectionSwitchMachine.can({ kind: 'starting' }, { type: 'start' })).toBe(false)
  })
})
