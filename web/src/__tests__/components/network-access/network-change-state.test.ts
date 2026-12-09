import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import { CHANGE_IDLE, isChanging, networkChangeMachine } from '@/components/network-access/network-change-state'

describe('network access change', () => {
  it('sends one change at a time and settles it', () => {
    const changing = networkChangeMachine.transition(CHANGE_IDLE, { type: 'send' })
    expect(isChanging(changing)).toBe(true)
    expect(isChanging(networkChangeMachine.transition(changing, { type: 'settle' }))).toBe(false)
  })

  it('rejects a second change while one is out, and a settle with none out', () => {
    const changing = networkChangeMachine.transition(CHANGE_IDLE, { type: 'send' })
    expect(() => networkChangeMachine.transition(changing, { type: 'send' })).toThrow(IllegalTransition)
    expect(() => networkChangeMachine.transition(CHANGE_IDLE, { type: 'settle' })).toThrow(IllegalTransition)
  })
})
