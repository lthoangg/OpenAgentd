/**
 * Who binds which key: the app's defaults, plugins' defaults and the user's
 * keymap, merged the way the app applies them (user over plugin over
 * default), for the Settings page and `KeymapSync`.
 */
import type { PluginContribution, UserKeybinding } from '@/api/client'
import { isPrimaryModifierOS } from '@/lib/keyboard-shortcut'
import { isReservedKey } from '@/lib/keyboard/keymap'
import type { OS } from '@/hooks/use-platform'

export interface PluginKeyBinding {
  contribution: PluginContribution
  commandId: string
  /** `plugin.<plugin>.<command>` */
  command: string
  key: string
  source: 'plugin' | 'user'
}

export function pluginCommandId(plugin: string, command: string): string {
  return `plugin.${plugin}.${command}`
}

/** Every plugin command with a key: the user's binding, else the plugin's default. */
export function pluginKeyBindings(plugins: readonly PluginContribution[], user: readonly UserKeybinding[]): PluginKeyBinding[] {
  const mine = new Map(user.map((b) => [b.command, b.key]))
  const out: PluginKeyBinding[] = []
  for (const contribution of plugins) {
    const defaults = new Map((contribution.keybindings ?? []).map((k) => [k.command, k.key]))
    for (const cmd of contribution.commands) {
      const command = pluginCommandId(contribution.plugin, cmd.id)
      const userKey = mine.get(command)
      const key = mine.has(command) ? userKey : defaults.get(cmd.id)
      if (!key || isReservedKey(key)) continue
      out.push({ contribution, commandId: cmd.id, command, key, source: mine.has(command) ? 'user' : 'plugin' })
    }
  }
  return out
}

/** Keys bound to more than one command, with those commands. */
export function keyConflicts(rows: readonly { command: string; key: string | null }[]): Map<string, string[]> {
  const byKey = new Map<string, string[]>()
  for (const row of rows) {
    if (!row.key) continue
    const id = row.key.toLowerCase()
    byKey.set(id, [...(byKey.get(id) ?? []), row.command])
  }
  return new Map([...byKey].filter(([, commands]) => commands.length > 1))
}

const NAMED = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'])

/**
 * The key press spelled the keymap's way (Mod+Shift+E), or null while it
 * is only modifiers, carries neither Mod nor Ctrl (such a key would fire
 * while someone types), or both (⌘⌃, or Ctrl with the Windows key: no
 * shortcut matches that). Letters and digits are the character on the
 * keycap, so the layout's own letter is recorded; with Alt (⌥T prints "†"),
 * or Shift on a digit, they come from the physical key.
 */
export function keyFromEvent(event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, os: OS): string | null {
  const mac = isPrimaryModifierOS(os)
  const mod = mac ? event.metaKey : event.ctrlKey
  const ctrl = mac && event.ctrlKey
  if (mod === ctrl || (!mac && event.metaKey)) return null
  let key: string | null = null
  if (!event.altKey && /^[a-z]$/i.test(event.key)) key = event.key.toUpperCase()
  else if (!event.altKey && !event.shiftKey && /^[0-9]$/.test(event.key)) key = event.key
  else if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3)
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5)
  else if (event.code === 'Space') key = 'Space'
  else if (NAMED.has(event.key)) key = event.key
  else if (event.key.length === 1) key = event.key.toUpperCase()
  if (!key) return null
  return [mod ? 'Mod' : 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', key].filter(Boolean).join('+')
}

/** The user's keymap with `command` set to `key` (`undefined` drops the user's binding: back to the default). */
export function withBinding(user: readonly UserKeybinding[], command: string, key: string | null | undefined): UserKeybinding[] {
  const rest = user.filter((b) => b.command !== command)
  return key === undefined ? rest : [...rest, { command, key }]
}
