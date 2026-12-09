/**
 * Whether the user's last input was a pointer (a finger, a pen or a mouse)
 * or a key, for code that moves focus by script (``hooks/useModalFocus``).
 *
 * WebKit, and Chromium after a touch, treat a script ``focus()`` as keyboard
 * focus and draw the ring: a sheet a tap opened, or the chip it hands focus
 * back to, wore a ring nobody asked for. Focus moved after a pointer goes
 * through ``focusQuietly`` instead; after a key it keeps the ring, so a
 * keyboard user still sees where they are.
 *
 * Two capture listeners on the document, added on first import. Before any
 * input it answers "keyboard", which keeps the ring.
 */
let pointer = false

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => { pointer = true }, { capture: true, passive: true })
  document.addEventListener('keydown', (event) => {
    // A modifier held for a shortcut click is still a pointer action.
    if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta') return
    pointer = false
  }, { capture: true, passive: true })
}

/** The last input was a pointer, not a key. */
export function lastInputWasPointer(): boolean {
  return pointer
}
