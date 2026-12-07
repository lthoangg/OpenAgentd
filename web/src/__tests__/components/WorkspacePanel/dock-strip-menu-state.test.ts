import { describe, expect, it } from 'bun:test'
import {
  STRIP_MENU_CLOSED,
  dockStripMenuMachine,
  stripMenuAt,
  type DockStripMenu,
  type DockStripMenuEvent,
} from '@/components/WorkspacePanel/dock-strip-menu-state'

const AT = { x: 1, y: 2 }
const STATES: DockStripMenu[] = [
  STRIP_MENU_CLOSED,
  { kind: 'tab', id: 'a', at: AT },
  { kind: 'add', at: AT },
  { kind: 'list', at: AT },
]
const EVENTS: DockStripMenuEvent[] = [
  { type: 'openTab', id: 'b', at: AT },
  { type: 'openAdd', at: AT },
  { type: 'openList', at: AT },
  { type: 'close', menu: 'tab' },
]
const step = (s: DockStripMenu, ...events: DockStripMenuEvent[]) => events.reduce(dockStripMenuMachine.transition, s)

describe('dock strip menu', () => {
  it('takes every event in every state: opening one replaces the open one', () => {
    for (const state of STATES) {
      for (const event of EVENTS) expect(dockStripMenuMachine.can(state, event)).toBe(true)
    }
    expect(step({ kind: 'tab', id: 'a', at: AT }, { type: 'openAdd', at: { x: 5, y: 5 } })).toEqual({ kind: 'add', at: { x: 5, y: 5 } })
  })

  it('a menu closes itself; the late dismiss of a replaced menu changes nothing', () => {
    const tab: DockStripMenu = { kind: 'tab', id: 'a', at: AT }
    expect(step(tab, { type: 'close', menu: 'tab' })).toBe(STRIP_MENU_CLOSED)
    const replaced = step(tab, { type: 'openList', at: AT })
    expect(step(replaced, { type: 'close', menu: 'tab' })).toBe(replaced)
    expect(step(STRIP_MENU_CLOSED, { type: 'close', menu: 'add' })).toBe(STRIP_MENU_CLOSED)
  })

  it('a right click on another tab moves the tab menu to it', () => {
    expect(step({ kind: 'tab', id: 'a', at: AT }, { type: 'openTab', id: 'b', at: { x: 9, y: 9 } })).toEqual({ kind: 'tab', id: 'b', at: { x: 9, y: 9 } })
  })

  it('says where the "+" menu and the list are open', () => {
    expect(stripMenuAt({ kind: 'add', at: AT }, 'add')).toBe(AT)
    expect(stripMenuAt({ kind: 'add', at: AT }, 'list')).toBeNull()
    expect(stripMenuAt(STRIP_MENU_CLOSED, 'add')).toBeNull()
  })
})
