/**
 * Whether this page is on its way out (a reload onto another server, or
 * any navigation away), held as the page life machine
 * (``page-life-state.ts``). WebKit fires `visibilitychange` to hidden for a
 * document it unloads, and the phone must not read that as the app going to
 * the background: the new page never says it came back. The session store
 * reads it too, so a stream that ends because the page went is not taken
 * for a failure.
 */
import { PAGE_LIVE, pageLifeMachine, type PageLifeEvent } from './page-life-state'

let pageLife = PAGE_LIVE

function move(event: PageLifeEvent): void {
  pageLife = pageLifeMachine.transition(pageLife, event)
}

/** How long a self-reload may go without a `pagehide` before the page counts as staying. */
export const RELOAD_GRACE_MS = 3000

let stayTimer: ReturnType<typeof setTimeout> | undefined

/** The page is unloading (`pagehide`). */
export function markPageUnloading(): void {
  clearTimeout(stayTimer)
  move({ type: 'leave' })
}

/**
 * The app is about to call `location.reload()`: leaving from now, so the
 * `visibilitychange` WebKit fires first is not read as going to the
 * background. A reload the person cancels with Stay (an unsaved-settings
 * prompt) never fires `pagehide` and cannot be seen otherwise, so the page
 * is live again after a grace period without one.
 */
export function markPageReloading(): void {
  markPageUnloading()
  stayTimer = setTimeout(() => move({ type: 'stay' }), RELOAD_GRACE_MS)
}

/** A page restored from the back/forward cache is live again. */
export function resetPageUnloading(): void {
  move({ type: 'restore' })
}

export function pageUnloading(): boolean {
  return pageLife.kind === 'leaving'
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', markPageUnloading)
  window.addEventListener('pageshow', (event: PageTransitionEvent) => {
    if (event.persisted) resetPageUnloading()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') move({ type: 'shown' })
  })
}
