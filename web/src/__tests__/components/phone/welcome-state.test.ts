import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import { NO_WELCOME, welcomeEvent, welcomeMachine, welcomeStep, type Welcome } from '@/components/phone/welcome-state'

describe('first screen', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(welcomeMachine.moves().map(([s, e]) => `${s}/${e}`))
    const states: Welcome[] = [NO_WELCOME, { kind: 'welcome' }, { kind: 'all_set' }]
    for (const state of states) {
      for (const type of ['shown', 'joined'] as const) {
        if (listed.has(`${state.kind}/${type}`)) continue
        expect(() => welcomeStep(state, { type })).toThrow(IllegalTransition)
      }
    }
  })

  it('says all set once the first screen gave way to a connected account', () => {
    const shown = welcomeStep(NO_WELCOME, welcomeEvent(NO_WELCOME, true, false)!)
    // Gone, but not connected yet (other ways to connect): it waits.
    expect(welcomeEvent(shown, false, false)).toBeNull()
    const allSet = welcomeStep(shown, welcomeEvent(shown, false, true)!)
    expect(allSet.kind).toBe('all_set')
    expect(welcomeEvent(allSet, false, true)).toBeNull()
  })

  it('never says all set on a device that did not show its first screen', () => {
    expect(welcomeEvent(NO_WELCOME, false, true)).toBeNull()
  })
})
