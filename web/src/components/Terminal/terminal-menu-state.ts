import { defineMachine } from '@/utils/machine'

/**
 * The terminal's one open menu (``TerminalView``): on touch the ⋯ of the
 * selection bar opens a sheet, with a pointer a right click opens a menu
 * at the click. One shows at a time.
 *
 * - ``closed``: none.
 * - ``actions``: the touch ⋯ sheet.
 * - ``context``: the pointer menu, anchored ``at`` the click.
 */
export type TerminalMenu =
  | { kind: 'closed' }
  | { kind: 'actions' }
  | { kind: 'context'; at: { x: number; y: number } }

export type TerminalMenuEvent =
  | { type: 'openActions' }
  | { type: 'openContext'; at: { x: number; y: number } }
  | { type: 'close' }

export const MENU_CLOSED: TerminalMenu = { kind: 'closed' }

export const terminalMenuMachine = defineMachine<TerminalMenu, TerminalMenuEvent>('terminal menu', {
  closed: {
    openActions: () => ({ kind: 'actions' }),
    openContext: (_, e) => ({ kind: 'context', at: e.at }),
    // A sheet's close can come after its button already closed it.
    close: (s) => s,
  },
  actions: {
    // A second long press lands on the sheet's backdrop: it stays open.
    openActions: (s) => s,
    close: () => MENU_CLOSED,
  },
  context: {
    // A right click elsewhere on the terminal moves the menu there.
    openContext: (_, e) => ({ kind: 'context', at: e.at }),
    close: () => MENU_CLOSED,
  },
})

export const terminalMenuStep = (s: TerminalMenu, e: TerminalMenuEvent): TerminalMenu => terminalMenuMachine.transition(s, e)
