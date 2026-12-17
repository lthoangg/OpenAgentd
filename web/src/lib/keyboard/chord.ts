/**
 * Key chords: what a shortcut listens for, matched against a key press.
 *
 * ``mod`` is the platform's primary modifier (⌘ on macOS, Ctrl elsewhere,
 * see ``keyboard-shortcut.ts``); the other one must be up so a stray ⌘+Ctrl
 * never fires. Shift and Alt must match exactly, except that Shift is
 * ignored for a printed symbol whose character already carries it ("+" is
 * Shift+= on US layouts). ``code`` matches the physical key instead, for
 * chords whose character changes with the layout or with Alt (⌥C is "ç").
 * ``ctrl`` is the Control key itself on every OS (⌃Tab), for the few
 * chords that are Control even on macOS; it cannot combine with ``mod``.
 */
import type { OS } from '@/hooks/use-platform'
import { isPrimaryModifierOS } from '@/lib/keyboard-shortcut'

export interface KeyChord {
  key: string
  code?: string
  mod?: boolean
  ctrl?: boolean
  shift?: boolean
  alt?: boolean
}

function normalizeKey(key: string): string {
  if (key === 'Esc') return 'Escape'
  return key.length === 1 ? key.toLowerCase() : key
}

function isPrintedSymbol(chord: KeyChord): boolean {
  return !chord.code && chord.key.length === 1 && !/[a-z0-9]/i.test(chord.key)
}

export function matchChord(event: KeyboardEvent, chord: KeyChord, os: OS): boolean {
  if (chord.ctrl) {
    if (!event.ctrlKey || event.metaKey) return false
  } else {
    const mac = isPrimaryModifierOS(os)
    const primary = mac ? event.metaKey : event.ctrlKey
    const other = mac ? event.ctrlKey : event.metaKey
    if (other || primary !== Boolean(chord.mod)) return false
  }
  if (event.altKey !== Boolean(chord.alt)) return false
  const shiftFree = chord.shift === undefined && isPrintedSymbol(chord)
  if (!shiftFree && event.shiftKey !== Boolean(chord.shift)) return false
  if (chord.code) return event.code === chord.code
  return normalizeKey(event.key) === normalizeKey(chord.key)
}

/** True while an input method is still composing (the key belongs to it). */
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}

/** Stable identity for a chord, e.g. to re-register when it changes. */
export function chordId(chord: KeyChord): string {
  return [chord.mod && 'mod', chord.ctrl && 'ctrl', chord.alt && 'alt', chord.shift && 'shift', chord.code ?? normalizeKey(chord.key)]
    .filter(Boolean)
    .join('+')
}

const ARROWS: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }

function keyLabel(key: string, mac: boolean): string {
  if (ARROWS[key]) return ARROWS[key]
  if (key === 'Escape' || key === 'Esc') return 'Esc'
  if (key === 'Enter') return mac ? '↵' : 'Enter'
  if (key === 'Backspace') return mac ? '⌫' : 'Backspace'
  if (key === 'Delete') return mac ? '⌦' : 'Delete'
  return key.length === 1 ? key.toUpperCase() : key
}

/** Human-readable label for any chord, e.g. ``⌥⌘↑``, ``Ctrl+Shift+D``, ``Esc``. */
export function formatChord(chord: KeyChord, os: OS): string {
  const mac = isPrimaryModifierOS(os)
  const key = keyLabel(chord.key, mac)
  if (mac) return `${chord.ctrl ? '⌃' : ''}${chord.alt ? '⌥' : ''}${chord.mod ? '⌘' : ''}${chord.shift ? '⇧' : ''}${key}`
  return [(chord.mod || chord.ctrl) && 'Ctrl', chord.alt && 'Alt', chord.shift && 'Shift', key].filter(Boolean).join('+')
}

/**
 * The ``aria-keyshortcuts`` value for a chord, e.g. ``Meta+Shift+D`` on
 * macOS and ``Control+Shift+D`` elsewhere. A button names its key this way
 * once; its tooltip hint is drawn from it (``parseAriaKeys``).
 */
export function ariaChord(chord: KeyChord, os: OS): string {
  const primary = isPrimaryModifierOS(os) ? 'Meta' : 'Control'
  const key = chord.key.length === 1 ? chord.key.toUpperCase() : chord.key === 'Esc' ? 'Escape' : chord.key
  return [chord.ctrl && 'Control', chord.mod && primary, chord.alt && 'Alt', chord.shift && 'Shift', key].filter(Boolean).join('+')
}

/**
 * The first chord an ``aria-keyshortcuts`` value names (it may list several,
 * space-separated), or ``null`` when it names none. ``Meta`` is the primary
 * modifier on macOS; elsewhere ``Control`` is.
 */
export function parseAriaKeys(value: string | null | undefined, os: OS): KeyChord | null {
  const first = value?.trim().split(/\s+/)[0]
  if (!first) return null
  // "Control++" is Control and the "+" key.
  const plusKey = first.endsWith('++') || first === '+'
  const parts = (plusKey ? first.slice(0, -1) : first).split('+').filter(Boolean)
  const key = plusKey ? '+' : parts.pop()
  if (!key) return null
  const mac = isPrimaryModifierOS(os)
  const chord: KeyChord = { key }
  for (const part of parts) {
    if (part === 'Shift') chord.shift = true
    else if (part === 'Alt') chord.alt = true
    else if (part === 'Meta') chord.mod = true
    else if (part === 'Control') {
      if (mac) chord.ctrl = true
      else chord.mod = true
    } else return null
  }
  return chord
}
