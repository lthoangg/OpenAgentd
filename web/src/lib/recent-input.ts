/**
 * Whether the person just pressed a key or touched the screen.
 *
 * Some motion is only right when the person caused the change: a fold that
 * data opens (the chat's workspace arriving after the sidebar tree on a page
 * load) should simply be open, while the same fold eases when they click it.
 * The capture listeners see every input before any handler runs, so a render
 * caused by that input reads it as recent.
 */
const RECENT_MS = 1000
let lastInputAt = Number.NEGATIVE_INFINITY

if (typeof window !== 'undefined') {
  const note = () => {
    lastInputAt = performance.now()
  }
  window.addEventListener('pointerdown', note, { capture: true, passive: true })
  window.addEventListener('keydown', note, { capture: true, passive: true })
}

export function followsInput(): boolean {
  return performance.now() - lastInputAt <= RECENT_MS
}
