import { describe, expect, it } from 'bun:test'

import type { PluginContribution } from '@/api/client'
import { keyConflicts, keyFromEvent, pluginKeyBindings, withBinding } from '@/components/keyboard/keymap-model'

const ev = (init: Partial<KeyboardEvent>) => ({ key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init })

const plugin: PluginContribution = {
  plugin: 'harbor',
  description: null,
  commands: [{ id: 'next', title: 'Next theme', keywords: [] }, { id: 'prev', title: 'Previous theme', keywords: [] }, { id: 'open', title: 'Open', keywords: [] }],
  panels: [],
  settings: false,
  keybindings: [{ command: 'next', key: 'Mod+Alt+T' }, { command: 'prev', key: 'Mod+Alt+R' }],
}

describe('keymap model', () => {
  it('spells a key press, and refuses one without ⌘/Ctrl', () => {
    expect(keyFromEvent(ev({ key: '†', code: 'KeyT', metaKey: true, altKey: true }), 'macos')).toBe('Mod+Alt+T')
    expect(keyFromEvent(ev({ key: 'e', code: 'KeyE', ctrlKey: true, shiftKey: true }), 'windows')).toBe('Mod+Shift+E')
    expect(keyFromEvent(ev({ key: 'k', code: 'KeyK', ctrlKey: true }), 'macos')).toBe('Ctrl+K')
    expect(keyFromEvent(ev({ key: ',', code: 'Comma', metaKey: true }), 'macos')).toBe('Mod+,')
    expect(keyFromEvent(ev({ key: 'G', code: 'KeyG', altKey: true, shiftKey: true }), 'macos')).toBeNull()
    expect(keyFromEvent(ev({ key: 'Meta', code: 'MetaLeft', metaKey: true }), 'macos')).toBeNull()
  })

  it('records the letter on the keycap, and refuses Ctrl with the Windows key', () => {
    // AZERTY: the key where QWERTY has Q prints "a".
    expect(keyFromEvent(ev({ key: 'a', code: 'KeyQ', ctrlKey: true }), 'windows')).toBe('Mod+A')
    // Dvorak: the key where QWERTY has J prints "h".
    expect(keyFromEvent(ev({ key: 'h', code: 'KeyJ', metaKey: true, shiftKey: true }), 'macos')).toBe('Mod+Shift+H')
    // Shift on a digit prints a symbol: the physical key names it.
    expect(keyFromEvent(ev({ key: '!', code: 'Digit1', metaKey: true, shiftKey: true }), 'macos')).toBe('Mod+Shift+1')
    expect(keyFromEvent(ev({ key: 'k', code: 'KeyK', ctrlKey: true, metaKey: true }), 'windows')).toBeNull()
    expect(keyFromEvent(ev({ key: 'k', code: 'KeyK', ctrlKey: true, metaKey: true }), 'linux')).toBeNull()
  })

  it('leaves out a plugin key kept for copy, paste, undo or quit', () => {
    const greedy: PluginContribution = { ...plugin, keybindings: [{ command: 'next', key: 'Mod+V' }, { command: 'prev', key: 'Ctrl+Shift+Z' }, { command: 'open', key: 'Mod+Shift+O' }] }
    expect(pluginKeyBindings([greedy], []).map((r) => r.key)).toEqual(['Mod+Shift+O'])
    expect(pluginKeyBindings([plugin], [{ command: 'plugin.harbor.next', key: 'Mod+C' }]).map((r) => r.commandId)).toEqual(['prev'])
  })

  it('takes the user key over the plugin default, and an unbound one away', () => {
    const rows = pluginKeyBindings([plugin], [{ command: 'plugin.harbor.next', key: 'Mod+Shift+N' }, { command: 'plugin.harbor.prev', key: null }, { command: 'plugin.harbor.open', key: 'Mod+Shift+O' }])
    expect(rows.map((r) => [r.command, r.key, r.source])).toEqual([
      ['plugin.harbor.next', 'Mod+Shift+N', 'user'],
      ['plugin.harbor.open', 'Mod+Shift+O', 'user'],
    ])
    expect(pluginKeyBindings([plugin], []).map((r) => [r.commandId, r.source])).toEqual([['next', 'plugin'], ['prev', 'plugin']])
  })

  it('finds keys bound twice, and edits one binding at a time', () => {
    expect([...keyConflicts([{ command: 'a', key: 'Mod+E' }, { command: 'b', key: 'mod+e' }, { command: 'c', key: null }])]).toEqual([['mod+e', ['a', 'b']]])
    const user = [{ command: 'app.newTab', key: 'Mod+Y' }]
    expect(withBinding(user, 'app.newTab', undefined)).toEqual([])
    expect(withBinding(user, 'app.sidebar', null)).toEqual([...user, { command: 'app.sidebar', key: null }])
  })
})
