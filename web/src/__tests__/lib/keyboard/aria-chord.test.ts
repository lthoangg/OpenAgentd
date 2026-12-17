/**
 * A button names its key once, in ``aria-keyshortcuts``; the tooltip hint is
 * read back from it. The two must round-trip on every platform.
 */
import { describe, expect, it } from 'bun:test'

import { APP_SHORTCUTS, ariaShortcut, chordOf, shortcutLabel } from '@/lib/app-shortcuts'
import { ariaChord, formatChord, parseAriaKeys } from '@/lib/keyboard/chord'

describe('ariaChord', () => {
  it('spells the primary modifier per platform', () => {
    expect(ariaChord({ key: 'D', mod: true, shift: true }, 'macos')).toBe('Meta+Shift+D')
    expect(ariaChord({ key: 'D', mod: true, shift: true }, 'windows')).toBe('Control+Shift+D')
    expect(ariaChord({ key: 'Enter' }, 'linux')).toBe('Enter')
    expect(ariaChord({ key: 'Tab', ctrl: true }, 'macos')).toBe('Control+Tab')
    expect(ariaChord({ key: 'f', mod: true }, 'ios')).toBe('Meta+F')
  })

  it('names every app shortcut the way its label reads', () => {
    for (const os of ['macos', 'windows', 'linux'] as const) {
      for (const shortcut of Object.values(APP_SHORTCUTS)) {
        const chord = parseAriaKeys(ariaShortcut(shortcut, os), os)
        expect(chord).not.toBeNull()
        expect(formatChord(chord!, os)).toBe(shortcutLabel(shortcut, os))
      }
    }
  })
})

describe('parseAriaKeys', () => {
  it('reads the first chord back', () => {
    expect(parseAriaKeys('Meta+Enter', 'macos')).toEqual({ key: 'Enter', mod: true })
    expect(parseAriaKeys('Control+Enter', 'windows')).toEqual({ key: 'Enter', mod: true })
    expect(parseAriaKeys('Control+Tab', 'macos')).toEqual({ key: 'Tab', ctrl: true })
    expect(parseAriaKeys('Shift+Enter Enter', 'linux')).toEqual({ key: 'Enter', shift: true })
    expect(parseAriaKeys('1', 'macos')).toEqual({ key: '1' })
    expect(parseAriaKeys('Control++', 'windows')).toEqual({ key: '+', mod: true })
  })

  it('names nothing for an empty or unknown value', () => {
    expect(parseAriaKeys(null, 'macos')).toBeNull()
    expect(parseAriaKeys('  ', 'macos')).toBeNull()
    expect(parseAriaKeys('Hyper+K', 'macos')).toBeNull()
  })

  it('round-trips with ariaChord', () => {
    const chord = chordOf(APP_SHORTCUTS.maximizeDock)
    expect(formatChord(parseAriaKeys(ariaChord(chord, 'macos'), 'macos')!, 'macos')).toBe('⌘⇧D')
    expect(formatChord(parseAriaKeys(ariaChord(chord, 'linux'), 'linux')!, 'linux')).toBe('Ctrl+Shift+D')
  })
})
