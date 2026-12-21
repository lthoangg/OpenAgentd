/**
 * Closing the canvas while a tab in it holds unsaved input (a half-written
 * automation) asks first. The tab registers its guard while it is shown;
 * every way the canvas closes (‹, the edge swipe, Android Back, Hide canvas)
 * goes through ``requestCanvasClose``.
 */

export interface CanvasCloseGuard {
  /** Something would be lost by closing now. */
  dirty: () => boolean
  /** Ask, and run ``close`` if the user discards. */
  ask: (close: () => void) => void
}

let current: CanvasCloseGuard | null = null

/** Register ``guard``; returns its removal. */
export function setCanvasCloseGuard(guard: CanvasCloseGuard): () => void {
  current = guard
  return () => {
    if (current === guard) current = null
  }
}

/** Close now and return true, or ask first and return false. */
export function requestCanvasClose(close: () => void): boolean {
  if (current?.dirty()) {
    current.ask(close)
    return false
  }
  close()
  return true
}
