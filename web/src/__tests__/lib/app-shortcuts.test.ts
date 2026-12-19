import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { APP_SHORTCUTS, DOCK_TAB_SHORTCUTS, NEXT_DOCK_TAB_CHORD, PLUGIN_PANEL_SHORTCUTS, PREV_DOCK_TAB_CHORD, chordOf, dockTabStepKeys, promptStepKeys, shortcutLabel } from '@/lib/app-shortcuts'
import { isPrimaryShortcut } from '@/lib/keyboard-shortcut'
import { formatChord, matchChord } from '@/lib/keyboard/chord'
import { HISTORY_ALT_BACK, HISTORY_ALT_FORWARD, usesAltArrowHistory } from '@/lib/keyboard/history-keys'

const srcDir = fileURLToPath(new URL('../../', import.meta.url))
/** Only the table and the low-level helpers may spell out a key. */
const ALLOWED = new Set(['lib/app-shortcuts.ts', 'lib/keyboard/keymap.ts', 'lib/keyboard-shortcut.ts'])
const LITERAL_SHORTCUT = /['"`]Mod\+|formatShortcut\(\s*['"`]|dispatchShortcutKey\(\s*['"`]/

describe('APP_SHORTCUTS', () => {
  // Compared as each OS presses them: off macOS the primary modifier is the
  // Control key, so a ``mod`` chord and a ``ctrl`` chord can be the same keys.
  for (const os of ['macos', 'windows', 'linux'] as const) {
    it(`assigns each key combination to exactly one command on ${os}`, () => {
      const prompts = promptStepKeys(os)
      const tabs = dockTabStepKeys(os)
      const chords = [
        ...Object.values(APP_SHORTCUTS).map((s) => chordOf(s)),
        prompts.previous, prompts.next,
        NEXT_DOCK_TAB_CHORD, PREV_DOCK_TAB_CHORD, tabs.next, tabs.prev,
        ...(usesAltArrowHistory(os) ? [HISTORY_ALT_BACK, HISTORY_ALT_FORWARD] : []),
      ]
      const combos = chords.map((chord) => formatChord(chord, os))
      const twice = combos.filter((combo, index) => combos.indexOf(combo) !== index)
      expect(twice).toEqual([])
    })
  }

  it('keeps bare ⌘S / Ctrl+S for Settings saves alone', () => {
    // Settings pages and editors bind Save inside the Settings modal (`within`);
    // the table lists it so the key is spelled out once. No other shortcut may
    // take bare S: an app-wide ⌘S would fire on every surface.
    const bareS = Object.entries(APP_SHORTCUTS)
      .filter(([, s]) => s.key.toUpperCase() === 'S' && !('shift' in s && s.shift))
      .map(([name]) => name)
    expect(bareS).toEqual(['save'])
    expect(chordOf(APP_SHORTCUTS.save)).toEqual({ key: 'S', mod: true, shift: false, alt: false })
    expect(shortcutLabel(APP_SHORTCUTS.save, 'macos')).toBe('⌘S')
    expect(shortcutLabel(APP_SHORTCUTS.save, 'windows')).toBe('Ctrl+S')
  })

  // An iPad's hardware keyboard drives apps with ⌘, as a Mac's does; Ctrl
  // shortcuts there read wrong and fight the system's own ⌘ set.
  it('uses ⌘ on iPad and iPhone keyboards, as on a Mac', () => {
    expect(shortcutLabel(APP_SHORTCUTS.newSession, 'ios')).toBe('⌘N')
    expect(isPrimaryShortcut(new KeyboardEvent('keydown', { key: 'n', metaKey: true }), 'ios')).toBe(true)
    expect(isPrimaryShortcut(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true }), 'ios')).toBe(false)
    expect(shortcutLabel(APP_SHORTCUTS.newSession, 'android')).toBe('Ctrl+N')
  })

  it('registers every shortcut on the platform primary modifier', () => {
    expect(chordOf(APP_SHORTCUTS.maximizeDock)).toEqual({ key: 'D', mod: true, shift: true, alt: false })
    expect(chordOf(APP_SHORTCUTS.newSession)).toEqual({ key: 'N', mod: true, shift: false, alt: false })
  })

  it('steps prompts with ⌥⌘↑ on macOS and Alt+↑ elsewhere', () => {
    expect(formatChord(promptStepKeys('macos').previous, 'macos')).toBe('⌥⌘↑')
    expect(formatChord(promptStepKeys('ios').next, 'ios')).toBe('⌥⌘↓')
    expect(formatChord(promptStepKeys('windows').previous, 'windows')).toBe('Alt+↑')
    expect(formatChord(promptStepKeys('linux').next, 'linux')).toBe('Alt+↓')
  })

  it('opens the run picker on ⌘. (Ctrl+.), matched on the physical key', () => {
    expect(chordOf(APP_SHORTCUTS.sessionSettings)).toEqual({ key: '.', code: 'Period', mod: true, shift: false, alt: false })
    expect(shortcutLabel(APP_SHORTCUTS.sessionSettings, 'macos')).toBe('⌘.')
    expect(shortcutLabel(APP_SHORTCUTS.sessionSettings, 'windows')).toBe('Ctrl+.')
  })

  it('opens the thinking menu on ⌘⇧. (Ctrl+Shift+.), the run picker\'s key with Shift', () => {
    expect(chordOf(APP_SHORTCUTS.runThinking)).toEqual({ key: '.', code: 'Period', mod: true, shift: true, alt: false })
    expect(shortcutLabel(APP_SHORTCUTS.runThinking, 'macos')).toBe('⌘⇧.')
    expect(shortcutLabel(APP_SHORTCUTS.runThinking, 'windows')).toBe('Ctrl+Shift+.')
    // One physical key, told apart by Shift: neither chord takes the other's press.
    const press = (shiftKey: boolean) => new KeyboardEvent('keydown', { key: shiftKey ? '>' : '.', code: 'Period', metaKey: true, shiftKey })
    expect(matchChord(press(false), chordOf(APP_SHORTCUTS.sessionSettings), 'macos')).toBe(true)
    expect(matchChord(press(true), chordOf(APP_SHORTCUTS.sessionSettings), 'macos')).toBe(false)
    expect(matchChord(press(true), chordOf(APP_SHORTCUTS.runThinking), 'macos')).toBe(true)
    expect(matchChord(press(false), chordOf(APP_SHORTCUTS.runThinking), 'macos')).toBe(false)
  })

  // OPE2-30's approved plan: every row of the canvas's "+" menu has a key.
  // The terminal's own Control+` stays with its shell.
  it('gives every canvas menu row its own key, spelled as the plan chose', () => {
    const label = (name: keyof typeof APP_SHORTCUTS) => shortcutLabel(APP_SHORTCUTS[name], 'macos')
    expect([label('openGit'), label('quickOpen')]).toEqual(['⌘⇧G', '⌘P'])
    expect([label('openHistory'), label('openSideQuestions'), label('openAutomations'), label('openUsage'), label('openPreview'), label('openTerminal')])
      .toEqual(['⌘⇧H', '⌘⇧B', '⌘⇧A', '⌘U', '⌘⇧P', '⌥⌘T'])
    expect(PLUGIN_PANEL_SHORTCUTS.map(label)).toEqual(['⌥⌘1', '⌥⌘2', '⌥⌘3', '⌥⌘4', '⌥⌘5', '⌥⌘6', '⌥⌘7'])
    expect(shortcutLabel(APP_SHORTCUTS.openTerminal, 'windows')).toBe('Ctrl+Alt+T')
    const codes: (string | undefined)[] = Object.values(APP_SHORTCUTS).map((s) => ('code' in s ? s.code : undefined))
    expect(codes).not.toContain('Backquote')
  })

  // ⌥T prints "†" on a Mac layout: the key is matched on the physical key.
  it('matches ⌥⌘T and ⌥⌘1 on the physical key, where Option changes the character', () => {
    const press = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { metaKey: true, altKey: true, ...init })
    expect(matchChord(press({ key: '†', code: 'KeyT' }), chordOf(APP_SHORTCUTS.openTerminal), 'macos')).toBe(true)
    expect(matchChord(press({ key: '¡', code: 'Digit1' }), chordOf(APP_SHORTCUTS.pluginSlot1), 'macos')).toBe(true)
    // Without Option, ⌘T is New tab and ⌘1 is the first tab.
    expect(matchChord(new KeyboardEvent('keydown', { key: 't', code: 'KeyT', metaKey: true }), chordOf(APP_SHORTCUTS.openTerminal), 'macos')).toBe(false)
    expect(matchChord(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', metaKey: true }), chordOf(APP_SHORTCUTS.pluginSlot1), 'macos')).toBe(false)
  })

  // The canvas is one tab strip (design/redesign.md → Stage layout): no
  // split keys, no keys that send a tab to a pane.
  it('has no split or pane keys', () => {
    expect(Object.keys(APP_SHORTCUTS).filter((name) => /split|pane/i.test(name))).toEqual([])
    const chords = Object.values(APP_SHORTCUTS).map(chordOf)
    expect(chords.filter((chord) => chord.key === '\\')).toEqual([])
    expect(chords.filter((chord) => 'ctrl' in chord && chord.ctrl && chord.alt && chord.key.startsWith('Arrow'))).toEqual([])
  })

  it('keeps the strip keys: ⌘1 to ⌘9, ⌘W and Maximize', () => {
    expect(DOCK_TAB_SHORTCUTS.map((name) => shortcutLabel(APP_SHORTCUTS[name], 'macos'))).toEqual(['⌘1', '⌘2', '⌘3', '⌘4', '⌘5', '⌘6', '⌘7', '⌘8', '⌘9'])
    expect(shortcutLabel(APP_SHORTCUTS.closeTab, 'macos')).toBe('⌘W')
  })

  it('has no Focus Mode key; ⌘⇧F is free', () => {
    expect('focusMode' in APP_SHORTCUTS).toBe(false)
    expect(shortcutLabel(APP_SHORTCUTS.findInSession, 'windows')).toBe('Ctrl+F')
  })

  it('formats labels for each platform', () => {
    expect(shortcutLabel(APP_SHORTCUTS.maximizeDock, 'macos')).toBe('⌘⇧D')
    expect(shortcutLabel(APP_SHORTCUTS.settings, 'windows')).toBe('Ctrl+,')
  })

  it('is the only place a shortcut key is spelled out', () => {
    const offenders: string[] = []
    for (const path of readdirSync(srcDir, { recursive: true, encoding: 'utf8' })) {
      if (path.startsWith('__tests__') || !/\.tsx?$/.test(path) || ALLOWED.has(path)) continue
      readFileSync(srcDir + path, 'utf8').split('\n').forEach((line, index) => {
        if (LITERAL_SHORTCUT.test(line)) offenders.push(`${path}:${index + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})
