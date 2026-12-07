import { defineMachine } from '@/utils/machine'

/**
 * A terminal tab's own surfaces (``TerminalTabButton``): its menu and the
 * rename field in its place. One at a time.
 *
 * - ``idle``: the tab.
 * - ``menu``: Rename, Clear, Close: at the pointer (``at``), or as a phone's
 *   action sheet (``at`` is ``null``).
 * - ``renaming``: the title is a text field in the tab's place.
 *
 * A menu row closes the menu before it runs, so Rename starts from ``idle``
 * as well as from F2 or a double click.
 */
export type TerminalTab =
  | { kind: 'idle' }
  | { kind: 'menu'; at: { x: number; y: number } | null }
  | { kind: 'renaming' }

export type TerminalTabEvent =
  | { type: 'openMenu'; at: { x: number; y: number } | null }
  /** The menu was dismissed (or a row closed it). */
  | { type: 'closeMenu' }
  | { type: 'rename' }
  /** The rename field was submitted or cancelled. */
  | { type: 'renamed' }

export const TAB_IDLE: TerminalTab = { kind: 'idle' }

export const terminalTabMachine = defineMachine<TerminalTab, TerminalTabEvent>('terminal tab', {
  idle: {
    openMenu: (_, e) => ({ kind: 'menu', at: e.at }),
    rename: () => ({ kind: 'renaming' }),
    // A menu's dismiss can land after its row already closed it.
    closeMenu: (s) => s,
  },
  menu: {
    // A right click elsewhere on the tab moves the menu there.
    openMenu: (_, e) => ({ kind: 'menu', at: e.at }),
    closeMenu: () => TAB_IDLE,
    rename: () => ({ kind: 'renaming' }),
  },
  renaming: {
    renamed: () => TAB_IDLE,
  },
})

export const terminalTabStep = (s: TerminalTab, e: TerminalTabEvent): TerminalTab => terminalTabMachine.transition(s, e)
