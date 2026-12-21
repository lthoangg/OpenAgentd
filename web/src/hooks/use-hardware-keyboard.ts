/**
 * Whether a hardware keyboard has been used in this page: a key a soft
 * keyboard never sends (a modifier chord, Tab, Escape, an arrow) was pressed.
 * Nothing in the browser says a keyboard is attached, so the first such key
 * is the evidence, and it stays true for the page's life. A phone uses it to
 * offer keyboard-only settings (Keyboard shortcuts) only to someone who can
 * press the keys.
 */
import { useSyncExternalStore } from 'react'

const HARDWARE_ONLY_KEYS = new Set(['Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

let seen = false
const listeners = new Set<() => void>()

function onKeyDown(event: KeyboardEvent) {
  if (seen) return
  if (!(event.metaKey || event.ctrlKey || event.altKey || HARDWARE_ONLY_KEYS.has(event.key))) return
  seen = true
  window.removeEventListener('keydown', onKeyDown, true)
  for (const listener of listeners) listener()
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => { listeners.delete(onChange) }
}

/**
 * Listen from the app's start (``main.tsx`` imports this module), not from
 * when a page that asks mounts: the key that shows a keyboard is often
 * pressed before Settings opens.
 */
export function installHardwareKeyboardWatch(): void {
  if (typeof window === 'undefined' || seen) return
  window.addEventListener('keydown', onKeyDown, true)
}

export function useHardwareKeyboard(): boolean {
  return useSyncExternalStore(subscribe, () => seen, () => false)
}

/** Tests: forget the keyboard seen by an earlier test, and listen again. */
export function _resetHardwareKeyboard(): void {
  seen = false
  installHardwareKeyboardWatch()
}

installHardwareKeyboardWatch()
