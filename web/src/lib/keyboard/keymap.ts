/**
 * The user's keymap (``/settings/keybindings``) read the app's way: a
 * binding names an app shortcut as ``app.<name>`` and is spelled like
 * Mod+Shift+E (Mod is the platform's primary modifier). It always carries
 * Mod or Ctrl, so it never takes a key while someone types. Kept out of the
 * startup bundle: only the keymap sync and Settings load it.
 */
import { DEFAULT_APP_SHORTCUTS, setAppShortcuts, type AppShortcut, type AppShortcutName } from '@/lib/app-shortcuts'

/** The command id a keymap names an app shortcut by. */
export function appCommandId(name: AppShortcutName): string {
  return `app.${name}`
}

const NAMED_KEYS: Record<string, string> = { Space: ' ' }

/**
 * Keys kept for editing and the window: copy, cut, paste, select all, undo,
 * redo and quit. No keymap binding may take them (the server refuses them
 * too). Ctrl is Mod off macOS, and the keymap is shared across devices, so
 * both spellings are kept.
 */
const RESERVED = new Set(['C', 'X', 'V', 'A', 'Z', 'Shift+Z', 'Y', 'Q'].flatMap((k) => [`mod+${k}`, `ctrl+${k}`].map((s) => s.toLowerCase())))

/** True for a key kept for editing or quitting (`Mod+C`, `Ctrl+V`, …). */
export function isReservedKey(text: string): boolean {
  return RESERVED.has(text.split('+').map((p) => p.trim()).join('+').toLowerCase())
}

/**
 * ``Mod+Shift+E`` → the shortcut it spells; ``null`` when it is not one the
 * app can bind (no Mod or Ctrl, or both, an unknown part, or a reserved key).
 */
export function parseShortcutKey(text: string): AppShortcut | null {
  if (isReservedKey(text)) return null
  const parts = text.split('+')
  let key = parts.pop() ?? ''
  if (key === '' && parts.at(-1) === '') {
    parts.pop()
    key = '+'
  }
  let mod = false
  let ctrl = false
  let alt = false
  let shift = false
  for (const part of parts) {
    const p = part.trim().toLowerCase()
    if (p === 'mod') mod = true
    else if (p === 'ctrl') ctrl = true
    else if (p === 'alt') alt = true
    else if (p === 'shift') shift = true
    else return null
  }
  if (mod === ctrl || !key) return null
  const shortcut: AppShortcut = { key: NAMED_KEYS[key] ?? key, shift, alt }
  if (ctrl) shortcut.ctrl = true
  // A letter or digit matches the character on the keycap, as the app's own
  // shortcuts do, so AZERTY and Dvorak users get the key they see. With Alt
  // (⌥T prints "†"), or Shift on a digit, the character changes: those match
  // the physical key instead.
  if (/^[A-Z]$/i.test(key) && alt) shortcut.code = `Key${key.toUpperCase()}`
  else if (/^[0-9]$/.test(key) && (alt || shift)) shortcut.code = `Digit${key}`
  return shortcut
}

/** A shortcut spelled the keymap's way, e.g. ``Mod+Shift+E``; ``null`` when unbound. */
export function shortcutKey(shortcut: AppShortcut): string | null {
  if (shortcut.unbound) return null
  const key = shortcut.key === ' ' ? 'Space' : shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key
  return [shortcut.ctrl ? 'Ctrl' : 'Mod', shortcut.alt && 'Alt', shortcut.shift && 'Shift', key].filter(Boolean).join('+')
}

/**
 * The user's keymap over the defaults: each ``app.<name>`` binding replaces
 * that shortcut (``key: null`` unbinds it); a key the app cannot bind keeps
 * the default. Returns whether anything changed.
 */
export function applyUserShortcuts(bindings: readonly { command: string; key: string | null }[]): boolean {
  const next: Record<string, AppShortcut> = { ...DEFAULT_APP_SHORTCUTS }
  for (const { command, key } of bindings) {
    const name = command.startsWith('app.') ? command.slice(4) : null
    if (!name || !(name in DEFAULT_APP_SHORTCUTS)) continue
    const base = DEFAULT_APP_SHORTCUTS[name as AppShortcutName] as AppShortcut
    if (key === null) {
      next[name] = { ...base, unbound: true }
      continue
    }
    const parsed = parseShortcutKey(key)
    if (parsed) next[name] = { ...parsed, switcher: base.switcher }
  }
  return setAppShortcuts(next as Record<AppShortcutName, AppShortcut>)
}
