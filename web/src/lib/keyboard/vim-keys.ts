/**
 * The keys Vim mode owns, and the check that a press is one of them.
 *
 * This module is deliberately tiny: the preview tab's keymap reads it, while
 * the rest of the mode (its bindings and scroll targets) loads only once the
 * mode is on.
 *
 * The keys are internal chords like F6, never ``keybindings.json`` entries:
 * the keymap only takes modifier chords, and a mode key must never be
 * recorded over an app shortcut. ``VIM_MODE_CHORDS`` is compared against
 * every app shortcut chord on both platforms by a test, so a new key cannot
 * quietly shadow one.
 */
import type { KeyChord } from './chord'

/** Lines one press scrolls, a reading step that stays small on a long turn. */
export const VIM_SCROLL_LINES = 3

export const VIM_SCROLL_DOWN_CHORD: KeyChord = { key: 'j' }
export const VIM_SCROLL_UP_CHORD: KeyChord = { key: 'k' }
export const VIM_RELOAD_PREVIEW_CHORD: KeyChord = { key: 'r' }

/** Every key the mode owns; no app shortcut may share one (see the test). */
export const VIM_MODE_CHORDS: readonly KeyChord[] = [
  VIM_SCROLL_DOWN_CHORD,
  VIM_SCROLL_UP_CHORD,
  VIM_RELOAD_PREVIEW_CHORD,
]

const VIM_MODE_KEYS = 'jkr'

/**
 * True for a bare mode key: no modifier, no Shift (so ``J`` stays a typed
 * capital), one lowercase letter the mode owns.
 */
export function isVimModeKey(event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
  return event.key.length === 1 && VIM_MODE_KEYS.includes(event.key)
}
