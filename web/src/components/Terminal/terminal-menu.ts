/**
 * The terminal surface's menus, from one list of actions:
 *
 * - With a pointer, right-click opens the full menu with each row's keys
 *   (``terminalMenuItems``, ``TerminalContextMenu``).
 * - On touch, a hold selects (``use-terminal-touch.ts``) and a bar floats
 *   over the selection (``touchBarItems``): Copy, Paste, Add to chat, or
 *   on a blank cell Paste and Select all. Its ⋯ opens the rest as a sheet
 *   (``touchMoreItems``): Select all, Find, the line field switch, Clear.
 */
import type { OS } from '@/hooks/use-platform'
import { formatChord } from '@/lib/keyboard/chord'
import { isPrimaryModifierOS } from '@/lib/keyboard-shortcut'
import { addToChatShortcutLabel } from './terminal-keys'

export type TerminalMenuAction = 'copy' | 'paste' | 'select-all' | 'find' | 'add-to-chat' | 'clear' | 'line-field'

export interface TerminalMenuItem {
  action: TerminalMenuAction
  label: string
  disabled?: boolean
  separatorBefore?: boolean
  /** The key that does the same, spelled for the pointer menu. */
  keys?: string
}

/** A terminal chord: ⌘ + key on macOS, Ctrl+Shift + key elsewhere (plain Ctrl is the shell's). */
function terminalChord(key: string, os: OS): string {
  return formatChord(isPrimaryModifierOS(os) ? { key, mod: true } : { key, ctrl: true, shift: true }, os)
}

/** The pointer menu, with each row's keys. */
export function terminalMenuItems({ hasSelection, os }: { hasSelection: boolean; os: OS }): TerminalMenuItem[] {
  const keys = (key: string) => terminalChord(key, os)
  return [
    { action: 'copy', label: 'Copy', disabled: !hasSelection, keys: keys('c') },
    { action: 'paste', label: 'Paste', keys: keys('v') },
    { action: 'select-all', label: 'Select all' },
    { action: 'find', label: 'Find', separatorBefore: true, keys: keys('f') },
    { action: 'add-to-chat', label: 'Add to chat', disabled: !hasSelection, keys: addToChatShortcutLabel(os) },
    { action: 'clear', label: 'Clear', separatorBefore: true },
  ]
}

/** The bar over a touch selection; with nothing selected (a hold on a blank cell), what still applies. */
export function touchBarItems(hasSelection: boolean): TerminalMenuItem[] {
  return hasSelection
    ? [{ action: 'copy', label: 'Copy' }, { action: 'paste', label: 'Paste' }, { action: 'add-to-chat', label: 'Add to chat' }]
    : [{ action: 'paste', label: 'Paste' }, { action: 'select-all', label: 'Select all' }]
}

/** The bar's ⋯ sheet. ``lineFieldOn``: the line field shows, so its row turns it off. */
export function touchMoreItems(lineFieldOn: boolean): TerminalMenuItem[] {
  return [
    { action: 'select-all', label: 'Select all' },
    { action: 'find', label: 'Find' },
    { action: 'line-field', label: lineFieldOn ? 'Type in the terminal' : 'Type in a line field' },
    { action: 'clear', label: 'Clear', separatorBefore: true },
  ]
}
