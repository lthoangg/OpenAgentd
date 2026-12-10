import { describe, expect, it } from 'bun:test'
import { MENU_CLOSED, terminalMenuMachine, type TerminalMenu, type TerminalMenuEvent } from '@/components/Terminal/terminal-menu-state'
import { IllegalTransition } from '@/utils/machine'

const STATES: TerminalMenu[] = [
  MENU_CLOSED,
  { kind: 'actions' },
  { kind: 'context', at: { x: 1, y: 2 } },
]
const EVENTS: TerminalMenuEvent[] = [
  { type: 'openActions' },
  { type: 'openContext', at: { x: 5, y: 6 } },
  { type: 'close' },
]

describe('terminal menu', () => {
  it('rejects every move the table does not list: one menu at a time', () => {
    const listed = new Set(terminalMenuMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => terminalMenuMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(9 - 7)
  })

  it('a right click moves an open pointer menu', () => {
    const open = terminalMenuMachine.transition(MENU_CLOSED, { type: 'openContext', at: { x: 1, y: 2 } })
    expect(terminalMenuMachine.transition(open, { type: 'openContext', at: { x: 9, y: 9 } })).toEqual({ kind: 'context', at: { x: 9, y: 9 } })
  })

  it('a close with nothing open, or a second tap on ⋯, changes nothing', () => {
    expect(terminalMenuMachine.transition(MENU_CLOSED, { type: 'close' })).toBe(MENU_CLOSED)
    const actions: TerminalMenu = { kind: 'actions' }
    expect(terminalMenuMachine.transition(actions, { type: 'openActions' })).toBe(actions)
  })
})
