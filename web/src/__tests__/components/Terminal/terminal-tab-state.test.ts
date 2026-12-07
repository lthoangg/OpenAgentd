import { describe, expect, it } from 'bun:test'
import { TAB_IDLE, terminalTabMachine, type TerminalTab, type TerminalTabEvent } from '@/components/Terminal/terminal-tab-state'
import { IllegalTransition } from '@/utils/machine'

const STATES: TerminalTab[] = [TAB_IDLE, { kind: 'menu', at: { x: 1, y: 2 } }, { kind: 'menu', at: null }, { kind: 'renaming' }]
const EVENTS: TerminalTabEvent[] = [{ type: 'openMenu', at: null }, { type: 'closeMenu' }, { type: 'rename' }, { type: 'renamed' }]
const step = (s: TerminalTab, ...events: TerminalTabEvent[]) => events.reduce(terminalTabMachine.transition, s)

describe('terminal tab', () => {
  it('rejects every move the table does not list: no menu over the rename field', () => {
    const listed = new Set(terminalTabMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => terminalTabMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(16 - 10)
  })

  it('Rename from the menu closes it, then opens the field; the field ends back on the tab', () => {
    const menu = step(TAB_IDLE, { type: 'openMenu', at: null })
    const renaming = step(menu, { type: 'closeMenu' }, { type: 'rename' })
    expect(renaming).toEqual({ kind: 'renaming' })
    expect(step(renaming, { type: 'renamed' })).toBe(TAB_IDLE)
  })
})
