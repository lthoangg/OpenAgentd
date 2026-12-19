/**
 * The app's keyboard shortcuts, in one table.
 *
 * Registration (``useAppShortcut`` / ``appShortcut`` in ``lib/keyboard``),
 * labels in tooltips and the command palette, the chords swallowed behind
 * dialogs, and synthetic dispatch from native menu commands all read from
 * here, so a key changes in one place. Every shortcut uses the platform's
 * primary modifier (⌘ on macOS, Ctrl elsewhere; see ``keyboard-shortcut.ts``),
 * except the few marked ``ctrl``, which are the Control key on every OS (⌃⌥←).
 *
 * ``DEFAULT_APP_SHORTCUTS`` is the table as shipped; ``APP_SHORTCUTS`` is the
 * one in use, with the user's keymap over it (``applyUserShortcuts``, from
 * ``/settings/keybindings``). A user binding names the shortcut as
 * ``app.<name>`` and is spelled ``Mod+Shift+E`` (``parseShortcutKey``); it
 * always carries Mod or Ctrl, so it never takes a key while someone types.
 */
import type { OS } from '@/hooks/use-platform'
import { dispatchShortcutKey, formatShortcut, isPrimaryModifierOS } from '@/lib/keyboard-shortcut'
import { ariaChord, type KeyChord } from '@/lib/keyboard/chord'

export interface AppShortcut {
  key: string
  /** Match the physical key (layouts that print another character). */
  code?: string
  shift?: boolean
  alt?: boolean
  /** The Control key itself on every OS instead of the primary modifier. */
  ctrl?: boolean
  /** May replace an open overlay instead of being blocked by it. */
  switcher?: boolean
  /** The user took the key away: nothing is bound. */
  unbound?: boolean
}

export const DEFAULT_APP_SHORTCUTS = {
  newSession: { key: 'N' },
  // Open a folder as a workspace (File → Open Workspace… on the desktop).
  openWorkspace: { key: 'O' },
  // The run picker (model, thinking, account): one short chord, matched on
  // the physical key for layouts that print another character there.
  sessionSettings: { key: '.', code: 'Period' },
  // The run chip's thinking menu, on the same key with Shift: then a digit picks the level.
  runThinking: { key: '.', code: 'Period', shift: true },
  workspaceFiles: { key: 'D' },
  maximizeDock: { key: 'D', shift: true },
  // Find in this session's transcript (only while focus is in the chat).
  findInSession: { key: 'F' },
  quickOpen: { key: 'P', switcher: true },
  commandPalette: { key: 'K', switcher: true },
  // The palette opened on Switch Workspace/Session…, or on the current
  // workspace's sessions inside it.
  switchWorkspace: { key: 'L', switcher: true },
  workspaceSessions: { key: 'L', shift: true, switcher: true },
  // New tab: the canvas's "Open in canvas" menu, the canvas shown first.
  // Browsers keep ⌘T for their own tabs; it works in the desktop app.
  newTab: { key: 'T' },
  // Reopen the canvas tab closed last; like ⌘T, browsers keep it for their own.
  reopenTab: { key: 'T', shift: true },
  sidebar: { key: 'B' },
  // Search session titles in the sidebar (shown first if it was hidden).
  searchSessions: { key: 'F', shift: true },
  // The next chat in Needs you, landing on its question (⌘⌥J does it from any app).
  nextNeedsYou: { key: 'J' },
  // Between the Dashboard and the last session opened (desktop and tablet).
  dashboardToggle: { key: 'E' },
  focusChat: { key: 'I' },
  closeTab: { key: 'W' },
  settings: { key: ',', switcher: true },
  // Save the form on the open Settings page or editor. Bound only inside the
  // Settings modal (`within: settingsRoot`), never app-wide; listed here so the
  // key is spelled out in one place and swallowed behind dialogs like the rest.
  save: { key: 'S' },
  historyBack: { key: '[' },
  historyForward: { key: ']' },
  // One key per row of the canvas's "+" menu (Find file is ``quickOpen``).
  // Changes keeps its key; the terminal's own Control+` stays with its shell.
  // An Alt chord matches the physical key: ⌥T prints another character.
  openGit: { key: 'G', shift: true },
  openHistory: { key: 'H', shift: true },
  openSideQuestions: { key: 'B', shift: true },
  openAutomations: { key: 'A', shift: true },
  // ⌘U alone: the one free two-key ⌘ letter that means something here.
  openUsage: { key: 'U' },
  openPreview: { key: 'P', shift: true },
  openTerminal: { key: 'T', code: 'KeyT', alt: true },
  // Plugin panels by their order in the "+" menu; an open view is ⌘1–⌘9 by position.
  pluginSlot1: { key: '1', code: 'Digit1', alt: true },
  pluginSlot2: { key: '2', code: 'Digit2', alt: true },
  pluginSlot3: { key: '3', code: 'Digit3', alt: true },
  pluginSlot4: { key: '4', code: 'Digit4', alt: true },
  pluginSlot5: { key: '5', code: 'Digit5', alt: true },
  pluginSlot6: { key: '6', code: 'Digit6', alt: true },
  pluginSlot7: { key: '7', code: 'Digit7', alt: true },
  shortcutsHelp: { key: '/', switcher: true },
  // Dock tabs by position; matched on the digit key so layouts that print
  // another character there (AZERTY) work too. 9 is the last tab.
  dockTab1: { key: '1', code: 'Digit1' },
  dockTab2: { key: '2', code: 'Digit2' },
  dockTab3: { key: '3', code: 'Digit3' },
  dockTab4: { key: '4', code: 'Digit4' },
  dockTab5: { key: '5', code: 'Digit5' },
  dockTab6: { key: '6', code: 'Digit6' },
  dockTab7: { key: '7', code: 'Digit7' },
  dockTab8: { key: '8', code: 'Digit8' },
  dockTab9: { key: '9', code: 'Digit9' },
} as const satisfies Record<string, AppShortcut>

export type AppShortcutName = keyof typeof DEFAULT_APP_SHORTCUTS

/** The table in use: the defaults with the user's keymap over them. */
export const APP_SHORTCUTS: Record<AppShortcutName, AppShortcut> = { ...DEFAULT_APP_SHORTCUTS }

/**
 * The user's keys as last put in use, kept on this device so they hold from
 * the first key press: the keymap (`KeymapSync`) loads after the first
 * screen and then puts the server's in use.
 */
export const STORED_SHORTCUTS = 'oa.appShortcuts.v1'

export function restoreStoredShortcuts(): void {
  try {
    const saved = JSON.parse(localStorage.getItem(STORED_SHORTCUTS) ?? '{}') as Record<string, AppShortcut>
    for (const [name, shortcut] of Object.entries(saved)) {
      if (name in DEFAULT_APP_SHORTCUTS && typeof shortcut?.key === 'string') APP_SHORTCUTS[name as AppShortcutName] = shortcut
    }
  } catch {
    // No storage (private mode) or a bad value: the defaults until the keymap loads.
  }
}
restoreStoredShortcuts()

let keymapVersion = 0
const keymapListeners = new Set<() => void>()

/** Bumped each time the keymap in use changes; shortcut hooks re-render on it. */
export function getKeymapVersion(): number {
  return keymapVersion
}

export function subscribeKeymap(listener: () => void): () => void {
  keymapListeners.add(listener)
  return () => keymapListeners.delete(listener)
}

/** Puts `next` in use (``lib/keyboard/keymap.ts`` builds it); listeners hear of a change. */
export function setAppShortcuts(next: Record<AppShortcutName, AppShortcut>): boolean {
  let changed = false
  for (const name of Object.keys(DEFAULT_APP_SHORTCUTS) as AppShortcutName[]) {
    if (JSON.stringify(APP_SHORTCUTS[name]) !== JSON.stringify(next[name])) changed = true
    APP_SHORTCUTS[name] = next[name]
  }
  if (changed) {
    const changes = Object.fromEntries(Object.entries(APP_SHORTCUTS).filter(([name, shortcut]) => JSON.stringify(shortcut) !== JSON.stringify(DEFAULT_APP_SHORTCUTS[name as AppShortcutName])))
    try {
      localStorage.setItem(STORED_SHORTCUTS, JSON.stringify(changes))
    } catch {
      // No storage: the next start uses the defaults until the keymap loads.
    }
    keymapVersion += 1
    keymapListeners.forEach((listener) => listener())
  }
  return changed
}


/** ⌘1–⌘9 in order: the dock tab at that position, the last for 9. */
export const DOCK_TAB_SHORTCUTS = [
  'dockTab1', 'dockTab2', 'dockTab3', 'dockTab4', 'dockTab5', 'dockTab6', 'dockTab7', 'dockTab8', 'dockTab9',
] as const satisfies readonly AppShortcutName[]

/** ⌥⌘1–⌥⌘7 in order: the plugin panel at that position in the canvas's "+" menu. */
export const PLUGIN_PANEL_SHORTCUTS = [
  'pluginSlot1', 'pluginSlot2', 'pluginSlot3', 'pluginSlot4', 'pluginSlot5', 'pluginSlot6', 'pluginSlot7',
] as const satisfies readonly AppShortcutName[]

/** Next / previous dock tab: Control+Tab on every OS (not ⌘Tab, the app switcher). */
export const NEXT_DOCK_TAB_CHORD: KeyChord = { key: 'Tab', ctrl: true }
export const PREV_DOCK_TAB_CHORD: KeyChord = { key: 'Tab', ctrl: true, shift: true }
/**
 * The same steps the platform's way: ⌘⇧] / ⌘⇧[
 * on macOS, Ctrl+PageDown / PageUp elsewhere. Only the platform's own pair
 * is bound (``dockTabStepKeys``); the brackets match the physical key, which
 * prints "{" and "}" with Shift.
 */
const NEXT_DOCK_TAB_KEYS = {
  mac: { key: ']', code: 'BracketRight', mod: true, shift: true },
  other: { key: 'PageDown', ctrl: true, shift: false },
} as const satisfies Record<string, KeyChord>
const PREV_DOCK_TAB_KEYS = {
  mac: { key: '[', code: 'BracketLeft', mod: true, shift: true },
  other: { key: 'PageUp', ctrl: true, shift: false },
} as const satisfies Record<string, KeyChord>

/** The platform's own next / previous dock tab pair, beside ⌃Tab / ⌃⇧Tab. */
export function dockTabStepKeys(os: OS): { next: KeyChord; prev: KeyChord } {
  return isPrimaryModifierOS(os)
    ? { next: NEXT_DOCK_TAB_KEYS.mac, prev: PREV_DOCK_TAB_KEYS.mac }
    : { next: NEXT_DOCK_TAB_KEYS.other, prev: PREV_DOCK_TAB_KEYS.other }
}

/**
 * Previous / next prompt in the transcript: ⌥⌘↑ / ⌥⌘↓ on macOS, where Option
 * keeps bare ⌘↑/⌘↓ for the caret and scroll-to-end they already mean, and
 * Alt+↑ / Alt+↓ elsewhere, beside Alt+← / Alt+→ for back and forward.
 * Ctrl+Alt+arrow is not used: some Linux desktops take it to switch
 * workspaces.
 */
const PROMPT_STEP_KEYS = {
  mac: { previous: { key: 'ArrowUp', mod: true, alt: true, shift: false }, next: { key: 'ArrowDown', mod: true, alt: true, shift: false } },
  other: { previous: { key: 'ArrowUp', alt: true, shift: false }, next: { key: 'ArrowDown', alt: true, shift: false } },
} as const satisfies Record<string, { previous: KeyChord; next: KeyChord }>

export function promptStepKeys(os: OS): { previous: KeyChord; next: KeyChord } {
  return isPrimaryModifierOS(os) ? PROMPT_STEP_KEYS.mac : PROMPT_STEP_KEYS.other
}

/** The chord the keyboard dispatcher matches for a shortcut. */
export function chordOf(shortcut: AppShortcut): KeyChord {
  // Nothing a key press can produce: an unbound shortcut never fires.
  if (shortcut.unbound) return { key: 'Unbound', code: 'Unbound', mod: true }
  if (shortcut.ctrl) {
    const chord: KeyChord = { key: shortcut.key, ctrl: true, shift: shortcut.shift ?? false, alt: shortcut.alt ?? false }
    if (shortcut.code) chord.code = shortcut.code
    return chord
  }
  const chord: KeyChord = { key: shortcut.key, mod: true, alt: shortcut.alt ?? false }
  // A symbol key leaves Shift open: some layouts need it to type "/" or "[".
  const symbol = !shortcut.code && shortcut.key.length === 1 && !/[a-z0-9]/i.test(shortcut.key)
  if (shortcut.shift !== undefined || !symbol) chord.shift = shortcut.shift ?? false
  if (shortcut.code) chord.code = shortcut.code
  return chord
}

/** Every app chord, as bound now: swallowed behind dialogs even when nothing handles it. */
export function appShortcutChords(): readonly KeyChord[] {
  return [
    ...Object.values(APP_SHORTCUTS).filter((s) => !s.unbound).map((s) => chordOf(s)),
    // The macOS prompt keys carry ⌘, like the table's. Alt+↑ / Alt+↓ are left
    // out: ⌥↑ / ⌥↓ move the caret by paragraph on a Mac.
    PROMPT_STEP_KEYS.mac.previous,
    PROMPT_STEP_KEYS.mac.next,
  ]
}

/** Human-readable label, e.g. ``⌘⇧D`` or ``Ctrl+Shift+D``; empty when unbound. */
export function shortcutLabel(shortcut: AppShortcut, os: OS): string {
  if (shortcut.unbound) return ''
  return formatShortcut(shortcut.key, os, { shift: shortcut.shift, alt: shortcut.alt, ctrl: shortcut.ctrl })
}

/** The ``aria-keyshortcuts`` value, e.g. ``Meta+Shift+D`` or ``Control+Shift+D``; ``undefined`` when unbound. */
export function ariaShortcut(shortcut: AppShortcut, os: OS): string | undefined {
  if (shortcut.unbound) return undefined
  return ariaChord(chordOf(shortcut), os)
}

/** Fire the shortcut as a synthetic key press (palette items, native menus). */
export function dispatchAppShortcut(shortcut: AppShortcut, os: OS): void {
  if (shortcut.unbound) return
  dispatchShortcutKey(shortcut.key.toLowerCase(), os, { shift: shortcut.shift, alt: shortcut.alt, code: shortcut.code, ctrl: shortcut.ctrl })
}
