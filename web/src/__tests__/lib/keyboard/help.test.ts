import { describe, expect, it } from 'bun:test'

import { APP_SHORTCUTS, type AppShortcutName } from '@/lib/app-shortcuts'
import { formatChord } from '@/lib/keyboard/chord'
import { shortcutHelp } from '@/lib/keyboard/help'
import { VIM_KEY_TABLE } from '@/lib/keyboard/vim-key-table'

const find = (os: 'macos' | 'windows' | 'ios', label: string, desktopApp = false) =>
  shortcutHelp(os, { desktopApp }).flatMap((group) => group.entries).find((entry) => entry.label === label)

describe('formatChord', () => {
  it('formats any chord for each platform', () => {
    expect(formatChord({ key: 'W', mod: true }, 'macos')).toBe('⌘W')
    expect(formatChord({ key: 'W', mod: true }, 'windows')).toBe('Ctrl+W')
    expect(formatChord({ key: 'Enter', alt: true }, 'macos')).toBe('⌥↵')
    expect(formatChord({ key: 'Enter', shift: true }, 'linux')).toBe('Shift+Enter')
    expect(formatChord({ key: 'C', code: 'KeyC', alt: true }, 'windows')).toBe('Alt+C')
    expect(formatChord({ key: 'Escape' }, 'macos')).toBe('Esc')
    expect(formatChord({ key: 'Tab', ctrl: true }, 'macos')).toBe('⌃Tab')
    expect(formatChord({ key: 'Tab', ctrl: true, shift: true }, 'windows')).toBe('Ctrl+Shift+Tab')
    expect(formatChord({ key: 'Backspace', mod: true }, 'macos')).toBe('⌘⌫')
  })
})

describe('shortcutHelp', () => {
  it('groups the app table and the keys that live in one area', () => {
    const groups = shortcutHelp('macos').map((group) => group.title)
    // Redesign 6.2 (gallery page 7): App, Chat, Canvas, Moving around, Terminal.
    expect(groups).toEqual(['App', 'Chat', 'Canvas', 'Moving around', 'Terminal', 'Dialogs and viewers'])
    expect(shortcutHelp('macos', { desktopApp: true }).map((group) => group.title))
      .toEqual(['App', 'Chat', 'Canvas', 'Moving around', 'Terminal', 'Dialogs and viewers', 'Desktop app', 'From any app (when Global Shortcuts is on)'])
    expect(find('macos', 'Close tab')?.keys).toEqual(['⌘W'])
    expect(find('macos', 'Open workspace')?.keys).toEqual(['⌘O'])
    // The file finder is "Find file", not "Quick Open"
    expect(find('macos', 'Find file')?.keys).toEqual(['⌘P'])
    expect(find('macos', 'Quick Open')).toBeUndefined()
    expect(find('macos', 'Show or hide the canvas')?.keys).toEqual(['⌘D'])
    expect(find('macos', 'Maximize the canvas')?.keys).toEqual(['⌘⇧D'])
    expect(find('windows', 'Close tab')?.keys).toEqual(['Ctrl+W'])
    expect(find('macos', 'Keyboard shortcuts')?.keys).toEqual(['⌘/'])
    expect(find('macos', 'Comment on an element (toggle)')?.keys).toEqual(['⌥C'])
    expect(find('macos', 'Close the top dialog, menu or viewer')?.keys).toEqual(['Esc'])
    expect(find('macos', 'Open and leave a Command Palette list')?.keys).toEqual(['→', '←'])
  })

  it('lists the focus and dock tab keys, marking the ones browsers keep', () => {
    // The Build / Plan switch is gone (35f1be609): no row may name a key for it.
    const labels = shortcutHelp('macos').flatMap((group) => group.entries.map((entry) => entry.label))
    expect(labels.filter((label) => /build|plan/i.test(label))).toEqual([])

    expect(find('macos', 'Menu for the focused item')?.keys).toEqual(['⇧F10'])
    expect(find('macos', 'Open Changes')?.keys).toEqual(['⌘⇧G'])
    expect(find('macos', 'Previous and next tab in the strip')?.keys).toEqual(['←', '→'])
    expect(find('macos', 'Move the focused tab')?.keys).toEqual(['⌥⇧←', '⌥⇧→'])
    expect(find('macos', 'Next and previous tab (desktop app)')?.keys).toEqual(['⌃Tab', '⌃⇧Tab', '⌘⇧]', '⌘⇧['])
    expect(find('windows', 'Tab 1 to 8, and the last (desktop app)')?.keys).toEqual(['Ctrl+1', 'Ctrl+9'])
    expect(find('macos', 'Next and previous tab', true)?.keys).toEqual(['⌃Tab', '⌃⇧Tab', '⌘⇧]', '⌘⇧['])
    // Elsewhere the platform's own pair.
    expect(find('windows', 'Next and previous tab', true)?.keys).toEqual(['Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+PageDown', 'Ctrl+PageUp'])
  })

  it('lists every app shortcut once', () => {
    const labels = shortcutHelp('linux').flatMap((group) => group.entries.map((entry) => entry.label))
    expect(new Set(labels).size).toBe(labels.length)
    // Every APP_SHORTCUTS entry is named by exactly one row (tabs 1 to 9 by the range row).
    const named = shortcutHelp('macos').flatMap((group) => group.entries.flatMap((entry) => entry.shortcuts ?? []))
    for (const name of Object.keys(APP_SHORTCUTS) as AppShortcutName[]) {
      expect([name, named.filter((n) => n === name).length]).toEqual([name, 1])
    }
  })

  it('puts ⌘J under Moving around, and the composer yes keys under Session', () => {
    const group = (label: string) => shortcutHelp('macos').find((g) => g.entries.some((e) => e.label === label))?.title
    expect(group('Next session that needs you')).toBe('Moving around')
    expect(find('macos', 'Approve or answer')?.keys).toEqual(['⌘↵'])
    expect(find('macos', 'Approve and keep going')?.keys).toEqual(['⌘⇧↵'])
    expect(group('Approve or answer')).toBe('Chat')
    expect(group('Comment on an element (toggle)')).toBe('Canvas')
  })

  it('marks no key "(desktop app)" on an iPad or a phone with a keyboard: the keys work there', () => {
    const labels = shortcutHelp('ios').flatMap((group) => group.entries.map((entry) => entry.label))
    expect(labels.filter((label) => label.includes('(desktop app)'))).toEqual([])
    expect(find('ios', 'Tab 1 to 8, and the last')?.keys).toEqual(['⌘1', '⌘9'])
  })

  it('lists Search sessions on ⌘⇧F', () => {
    expect(find('macos', 'Search sessions')?.keys).toEqual(['⌘⇧F'])
    expect(find('windows', 'Search sessions')?.keys).toEqual(['Ctrl+Shift+F'])
  })

  it('lists the layout keys: terminals, find, areas; no split or pane keys', () => {
    for (const os of ['macos', 'windows'] as const) {
      const entries = shortcutHelp(os, { desktopApp: true }).flatMap((group) => group.entries)
      expect(entries.map((entry) => entry.label).filter((label) => /\bsplit|\bpanes?\b/i.test(label))).toEqual([])
      const keys = entries.flatMap((entry) => entry.keys)
      expect(keys.filter((key) => key.includes('\\') || /(⌃⌥|Ctrl\+Alt\+)[←→↑↓]/.test(key))).toEqual([])
    }
    // No terminal key: the palette and the panel's "+" menu open terminals.
    expect(find('macos', 'Show the terminal, or start one')).toBeUndefined()
    expect(find('macos', 'Focus mode')).toBeUndefined()
    expect(find('macos', 'Find in session')?.keys).toEqual(['⌘F'])
    expect(find('macos', 'Next and previous area')?.keys).toEqual(['F6', '⇧F6'])
    // The composer no longer minimizes.
    expect(find('macos', 'Minimize the input')).toBeUndefined()
  })

  it('lists Alt+arrows for back and forward off macOS only', () => {
    expect(find('windows', 'Back')?.keys).toEqual(['Ctrl+[', 'Alt+←'])
    expect(find('windows', 'Forward')?.keys).toEqual(['Ctrl+]', 'Alt+→'])
    expect(find('macos', 'Back')?.keys).toEqual(['⌘['])
  })

  it('lists the sidebar row keys', () => {
    expect(find('macos', 'Previous and next sidebar row')?.keys).toEqual(['↑', '↓'])
    expect(find('macos', 'First and last sidebar row')?.keys).toEqual(['Home', 'End'])
    expect(find('macos', 'Enter an open sidebar workspace')?.keys).toEqual(['→'])
    // Sidebar rows take no delete key, and nothing else does either.
    expect(find('macos', 'Delete the focused item')).toBeUndefined()
  })

  it('lists the keys a terminal really has, and no ⌘K clear (⌘K opens the palette)', () => {
    expect(find('macos', 'Clear the terminal')).toBeUndefined()
    expect(find('macos', 'Find in the terminal')?.keys).toEqual(['⌘F'])
    expect(find('windows', 'Find in the terminal')?.keys).toEqual(['Ctrl+Shift+F'])
    expect(find('windows', 'Add the selected text to the chat')?.keys).toEqual(['Ctrl+L'])
    expect(find('windows', 'Copy and paste')?.keys).toEqual(['Ctrl+Shift+C', 'Ctrl+Shift+V'])
    expect(find('macos', 'Copy and paste')).toBeUndefined()
  })

  it('names the send keys as the Send menu does', () => {
    expect(find('macos', 'Stop and send')?.keys).toEqual(['⌘↵'])
    expect(find('windows', 'Queue until done')?.keys).toEqual(['Alt+Enter'])
  })

  it('lists the desktop app window keys only in the desktop app', () => {
    expect(find('macos', 'New window', true)?.keys).toEqual(['⌘⇧N'])
    expect(find('windows', 'Zoom the app in and out', true)?.keys).toEqual(['Ctrl+=', 'Ctrl+-'])
    expect(find('macos', 'Actual size', true)?.keys).toEqual(['⌘0'])
    expect(find('macos', 'New window')).toBeUndefined()
    expect(find('macos', 'Zoom an image in and out')?.keys).toEqual(['+', '-'])
  })

  it('lists the opt-in global shortcuts of the desktop app', () => {
    expect(find('macos', 'Show OpenAgentd', true)?.keys).toEqual(['⌥⌘O'])
    // The same action in the app is ⌘J; from any app it adds ⌥.
    const global = shortcutHelp('windows', { desktopApp: true }).find((group) => group.title.startsWith('From any app'))
    expect(global?.entries.find((entry) => entry.label === 'Next session that needs you')?.keys).toEqual(['Ctrl+Alt+J'])
    expect(find('windows', 'Next session that needs you')?.keys).toEqual(['Ctrl+J'])
    // A browser has no global shortcuts to list.
    expect(find('windows', 'Show OpenAgentd')).toBeUndefined()
  })
})

describe('shortcutHelp — Vim mode', () => {
  it('lists the mode as its own group only while it is on, with the keys as typed', () => {
    const off = shortcutHelp('macos').map((group) => group.title)
    expect(off).not.toContain('Vim keybindings')
    const on = shortcutHelp('macos', { vimMode: true })
    expect(on.map((group) => group.title)).toContain('Vim keybindings')
    // It sits after Moving around, before Terminal.
    expect(on.map((group) => group.title).indexOf('Vim keybindings')).toBe(on.map((group) => group.title).indexOf('Moving around') + 1)
    const entries = on.find((group) => group.title === 'Vim keybindings')?.entries ?? []
    // The sheet lists the one key table, Space drawn by name.
    expect(entries).toEqual(VIM_KEY_TABLE.map((entry) => ({
      label: entry.label,
      keys: entry.keys.map((key) => (key === ' ' ? 'Space' : key)),
    })))
    expect(entries).toContainEqual({ label: 'Write a message', keys: ['i'] })
    expect(entries).toContainEqual({ label: 'Go to the first item', keys: ['g', 'g'] })
    expect(entries).toContainEqual({ label: 'Go to the previous session', keys: ['H'] })
    expect(entries).toContainEqual({ label: 'Go to the next session', keys: ['L'] })
    expect(entries).toContainEqual({ label: 'Go to the next canvas tab', keys: ['g', 't'] })
    expect(entries).toContainEqual({ label: 'Go to the previous canvas tab', keys: ['g', 'T'] })
    expect(entries).toContainEqual({ label: 'Open the last canvas tab', keys: ['g', '9'] })
    expect(entries).toContainEqual({ label: 'Leader key', keys: ['Space'] })
  })
})
