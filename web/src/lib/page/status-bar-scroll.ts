/**
 * The iOS shell's status bar tap: a tap on the status bar takes the page's
 * topmost visible vertical scroller to its start, as Apple's own apps do.
 *
 * The shell (``mobile/ios-widget/App/StatusBarTapBridge.swift``) turns the
 * tap into a `status-bar-tap` event; this module finds what should move and
 * moves it. The transcript registers its own handler
 * (``hooks/transcript-scroll/useAutoFollowScroll``) so the follow-the-end
 * logic lets go of the bottom first and does not pull the view back down.
 *
 * iOS only: the event exists nowhere else. The listener is loaded behind the
 * iOS check in ``App`` and imports the shell's event API dynamically, so the
 * main bundle never carries it.
 */
import { prefersReducedMotion } from '@/lib/motion'

/** The event the iOS shell emits for a status bar tap. */
export const STATUS_BAR_TAP_EVENT = 'status-bar-tap'

/** What a scroller's owner does instead of the plain scroll (the transcript). */
type ScrollTopHandler = () => void
const handlers = new WeakMap<HTMLElement, ScrollTopHandler>()

/** Let ``el`` scroll itself to its start on a status bar tap; stop on cleanup. */
export function registerScrollTopHandler(el: HTMLElement, handler: ScrollTopHandler): () => void {
  handlers.set(el, handler)
  return () => {
    if (handlers.get(el) === handler) handlers.delete(el)
  }
}

function isVerticalScroller(el: HTMLElement): boolean {
  const style = window.getComputedStyle(el)
  if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') return false
  return el.scrollHeight > el.clientHeight + 1
}

/** Not drawn if the element or an ancestor is hidden. */
function isVisible(el: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = window.getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
  }
  return true
}

/**
 * The stacking layer the element sits on: the highest z-index of its
 * positioned ancestors (``auto`` counting as 0). A sheet's scroller (z-50)
 * therefore wins over the page behind it, and two overlays of one layer
 * resolve by document order — the later one is the one opened on top.
 */
function layerOf(el: HTMLElement): number {
  let layer = 0
  for (let node: HTMLElement | null = el; node && node !== document.body; node = node.parentElement) {
    const style = window.getComputedStyle(node)
    if (style.position === 'static') continue
    const value = style.zIndex === 'auto' ? 0 : Number.parseInt(style.zIndex, 10)
    if (Number.isFinite(value) && value > layer) layer = value
  }
  return layer
}

/**
 * The topmost visible vertical scroller: the deepest layer wins, and on one
 * layer the one later in the document (an overlay opened over another).
 * Null when nothing on the page scrolls.
 */
export function findTopScroller(root: ParentNode = document): HTMLElement | null {
  let best: HTMLElement | null = null
  let bestLayer = -1
  for (const node of root.querySelectorAll('*')) {
    if (!(node instanceof HTMLElement)) continue
    if (!isVerticalScroller(node) || !isVisible(node)) continue
    const layer = layerOf(node)
    // Document order: a later candidate on the same layer replaces the
    // earlier one, which is what an overlay opened on top does.
    if (layer >= bestLayer) {
      best = node
      bestLayer = layer
    }
  }
  return best
}

/**
 * Take the topmost visible scroller to its start: smooth, instant under
 * reduced motion. The transcript's registered handler lets the follow
 * logic go first. True when something moved.
 */
export function scrollTopMostToStart(): boolean {
  const el = findTopScroller()
  if (!el) return false
  const handler = handlers.get(el)
  if (handler) {
    handler()
    return true
  }
  el.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  return true
}

/**
 * Listen for the shell's status bar tap until the returned stop runs.
 * Call only from the iOS shell's page (the event exists nowhere else).
 */
export async function startStatusBarScrollToTop(): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event')
  const stop = await listen(STATUS_BAR_TAP_EVENT, () => {
    scrollTopMostToStart()
  })
  return () => {
    stop()
  }
}
