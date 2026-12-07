import { defineMachine } from '@/utils/machine'

/**
 * The terminal's one open menu (``TerminalView``): its actions open as a
 * sheet on touch (a long press) or as a menu at the pointer (a right click),
 * and the key bar's More opens its own sheet. One shows at a time.
 *
 * - ``closed``: none.
 * - ``actions``: the touch action sheet.
 * - ``more``: the More keys sheet; ``withKeyboard`` when the soft keyboard
 *   was up as it opened, so a key from it gives the keyboard back.
 * - ``context``: the pointer menu, anchored ``at`` the click.
 */
export type TerminalMenu =
  | { kind: 'closed' }
  | { kind: 'actions' }
  | { kind: 'more'; withKeyboard: boolean }
  | { kind: 'context'; at: { x: number; y: number } }

export type TerminalMenuEvent =
  | { type: 'openActions' }
  | { type: 'openMore'; withKeyboard: boolean }
  | { type: 'openContext'; at: { x: number; y: number } }
  | { type: 'close' }

export const MENU_CLOSED: TerminalMenu = { kind: 'closed' }

export const terminalMenuMachine = defineMachine<TerminalMenu, TerminalMenuEvent>('terminal menu', {
  closed: {
    openActions: () => ({ kind: 'actions' }),
    openMore: (_, e) => ({ kind: 'more', withKeyboard: e.withKeyboard }),
    openContext: (_, e) => ({ kind: 'context', at: e.at }),
    // A sheet's close can come after its button already closed it.
    close: (s) => s,
  },
  actions: {
    // A second long press lands on the sheet's backdrop: it stays open.
    openActions: (s) => s,
    close: () => MENU_CLOSED,
  },
  more: {
    close: () => MENU_CLOSED,
  },
  context: {
    // A right click elsewhere on the terminal moves the menu there.
    openContext: (_, e) => ({ kind: 'context', at: e.at }),
    close: () => MENU_CLOSED,
  },
})

export const terminalMenuStep = (s: TerminalMenu, e: TerminalMenuEvent): TerminalMenu => terminalMenuMachine.transition(s, e)
