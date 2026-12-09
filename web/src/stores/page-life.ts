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

/** The page is about to unload (called before `location.reload()`, and on `pagehide`). */
export function markPageUnloading(): void {
  move({ type: 'leave' })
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
