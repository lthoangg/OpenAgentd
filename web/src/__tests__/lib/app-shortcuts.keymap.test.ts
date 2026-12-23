/**
 * The user's keymap over the shortcut table: a binding replaces the
 * default, `null` unbinds it, a key that could fire while typing is
 * ignored, and shortcut hooks hear about the change.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

import { APP_SHORTCUTS, DEFAULT_APP_SHORTCUTS, STORED_SHORTCUTS, appShortcutChords, chordOf, getKeymapVersion, restoreStoredShortcuts, shortcutLabel, subscribeKeymap } from '@/lib/app-shortcuts'
import { applyUserShortcuts, parseShortcutKey, shortcutKey } from '@/lib/keyboard/keymap'
import { matchChord } from '@/lib/keyboard/chord'

afterEach(() => {
  applyUserShortcuts([])
})

const press = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init)

describe('the user keymap', () => {
  it('parses keys the app can bind and refuses ones that fire while typing', () => {
    expect(parseShortcutKey('Mod+Shift+E')).toEqual({ key: 'E', shift: true, alt: false })
    expect(parseShortcutKey('Mod+Alt+T')).toEqual({ key: 'T', code: 'KeyT', shift: false, alt: true })
    expect(parseShortcutKey('Mod+Shift+2')?.code).toBe('Digit2')
    expect(parseShortcutKey('Ctrl+Alt+ArrowUp')).toEqual({ key: 'ArrowUp', shift: false, alt: true, ctrl: true })
    expect(parseShortcutKey('Mod++')?.key).toBe('+')
    expect(parseShortcutKey('Alt+Shift+G')).toBeNull()
    expect(parseShortcutKey('Mod+Ctrl+G')).toBeNull()
    expect(parseShortcutKey('Mod+Hyper+G')).toBeNull()
  })

  it('refuses the keys kept for copy, paste, undo and quit, in either spelling', () => {
    for (const key of ['Mod+C', 'Mod+X', 'mod+v', 'Mod+A', 'Mod+Z', 'Mod+Shift+Z', 'Mod+Y', 'Mod+Q', 'Ctrl+C', 'Ctrl+Shift+Z']) {
      expect(parseShortcutKey(key)).toBeNull()
    }
    expect(parseShortcutKey('Mod+Shift+C')).not.toBeNull()
    applyUserShortcuts([{ command: 'app.newTab', key: 'Mod+V' }])
    expect(APP_SHORTCUTS.newTab).toEqual(DEFAULT_APP_SHORTCUTS.newTab)
  })

  it('matches a letter by the character, so a rebound key follows the layout', () => {
    applyUserShortcuts([{ command: 'app.dashboardToggle', key: 'Mod+Shift+H' }])
    // Dvorak: "h" sits where QWERTY has J.
    expect(matchChord(press({ key: 'h', code: 'KeyJ', metaKey: true, shiftKey: true }), chordOf(APP_SHORTCUTS.dashboardToggle), 'macos')).toBe(true)
    expect(matchChord(press({ key: 'd', code: 'KeyH', metaKey: true, shiftKey: true }), chordOf(APP_SHORTCUTS.dashboardToggle), 'macos')).toBe(false)
  })

  it('spells a shortcut back the same way', () => {
    expect(shortcutKey(DEFAULT_APP_SHORTCUTS.dashboardToggle)).toBe('Mod+E')
    expect(shortcutKey(DEFAULT_APP_SHORTCUTS.maximizeDock)).toBe('Mod+Shift+D')
    expect(shortcutKey(parseShortcutKey('Ctrl+Alt+K')!)).toBe('Ctrl+Alt+K')
  })

  it('replaces a default, unbinds one, and tells listeners once', () => {
    let heard = 0
    const stop = subscribeKeymap(() => { heard += 1 })
    const before = getKeymapVersion()
    expect(applyUserShortcuts([{ command: 'app.dashboardToggle', key: 'Mod+Shift+Y' }, { command: 'app.newTab', key: null }, { command: 'app.unknown', key: 'Mod+U' }])).toBe(true)
    expect(applyUserShortcuts([{ command: 'app.dashboardToggle', key: 'Mod+Shift+Y' }, { command: 'app.newTab', key: null }])).toBe(false)
    stop()
    expect(heard).toBe(1)
    expect(getKeymapVersion()).toBe(before + 1)

    expect(shortcutLabel(APP_SHORTCUTS.dashboardToggle, 'macos')).toBe('⌘⇧Y')
    expect(matchChord(press({ key: 'y', code: 'KeyY', metaKey: true, shiftKey: true }), chordOf(APP_SHORTCUTS.dashboardToggle), 'macos')).toBe(true)
    expect(matchChord(press({ key: 'e', code: 'KeyE', metaKey: true }), chordOf(APP_SHORTCUTS.dashboardToggle), 'macos')).toBe(false)
    expect(APP_SHORTCUTS.newTab.unbound).toBe(true)
    expect(shortcutLabel(APP_SHORTCUTS.newTab, 'macos')).toBe('')
    expect(matchChord(press({ key: 't', code: 'KeyT', metaKey: true }), chordOf(APP_SHORTCUTS.newTab), 'macos')).toBe(false)
    expect(appShortcutChords().some((c) => c.key === 'Unbound')).toBe(false)
  })

  it('keeps the default for a key it cannot bind, and the switcher flag', () => {
    applyUserShortcuts([{ command: 'app.sidebar', key: 'Alt+B' }, { command: 'app.commandPalette', key: 'Mod+Shift+K' }])
    expect(APP_SHORTCUTS.sidebar).toEqual(DEFAULT_APP_SHORTCUTS.sidebar)
    expect(APP_SHORTCUTS.commandPalette.switcher).toBe(true)
  })

  it('keeps the keys on this device, so they hold before the keymap loads on the next start', () => {
    applyUserShortcuts([{ command: 'app.dashboardToggle', key: 'Mod+Shift+Y' }])
    const stored = JSON.parse(localStorage.getItem(STORED_SHORTCUTS) ?? '{}')
    expect(Object.keys(stored)).toEqual(['dashboardToggle'])
    // A new start: the table is the defaults until the stored keys are read.
    Object.assign(APP_SHORTCUTS, DEFAULT_APP_SHORTCUTS)
    restoreStoredShortcuts()
    expect(shortcutLabel(APP_SHORTCUTS.dashboardToggle, 'macos')).toBe('⌘⇧Y')
    applyUserShortcuts([])
    expect(localStorage.getItem(STORED_SHORTCUTS)).toBe('{}')
    localStorage.setItem(STORED_SHORTCUTS, '{"dashboardToggle": 3, "nope": {"key": "X"}')
    restoreStoredShortcuts()
    expect(APP_SHORTCUTS.dashboardToggle).toEqual(DEFAULT_APP_SHORTCUTS.dashboardToggle)
    localStorage.removeItem(STORED_SHORTCUTS)
  })
})

describe('the shortcut table the agent reads', () => {
  it('names every command with its default key', () => {
    const page = readFileSync(new URL('../../../../appv3/crates/agent/data/builtin_skills/self-healing/references/settings.md', import.meta.url), 'utf8')
    const table = Object.fromEntries([...page.matchAll(/`app\.(\w+)` \| (\S+) \|/g)].map((m) => [m[1], `Mod+${m[2]}`]))
    // The nine dock tabs share one cell.
    expect(page).toContain('| `app.dockTab1` … `app.dockTab9` | 1 … 9 |')
    const shipped = Object.fromEntries(
      Object.entries(DEFAULT_APP_SHORTCUTS).filter(([name]) => !name.startsWith('dockTab')).map(([name, shortcut]) => [name, shortcutKey(shortcut)]),
    )
    expect(table).toEqual(shipped)
  })
})
