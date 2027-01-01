/**
 * Crossfade the whole window across a change that repaints everything at
 * once (light ↔ dark, the text size), as macOS does when its appearance
 * changes, instead of every surface switching in one frame.
 *
 * Uses the View Transitions API where the engine has it; elsewhere, under
 * reduced motion, or in a hidden window, the change applies at once. The
 * crossfade's timing lives in index.css (``::view-transition-*(root)``).
 *
 * Only the window fades: while the page repaints, ``data-repainting`` turns
 * off the controls' own colour transitions (index.css), which would otherwise
 * run by the hundred underneath.
 */
import { prefersReducedMotion } from '@/lib/motion'

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { finished: Promise<void> }
}

function repaint(update: () => void): void {
  const root = document.documentElement
  root.dataset.repainting = ''
  try {
    update()
  } finally {
    // After the class observer that sets a plugin theme's colours, itself a
    // microtask (custom-theme.ts). Reading a size applies the new styles
    // while the transitions are still off.
    queueMicrotask(() => {
      void root.offsetHeight
      delete root.dataset.repainting
    })
  }
}

export function withViewTransition(update: () => void): void {
  const doc = typeof document === 'undefined' ? null : (document as ViewTransitionDocument)
  if (!doc?.startViewTransition || prefersReducedMotion() || doc.visibilityState !== 'visible') {
    if (doc) repaint(update)
    else update()
    return
  }
  try {
    doc.startViewTransition(() => repaint(update)).finished.catch(() => {})
  } catch {
    repaint(update)
  }
}
