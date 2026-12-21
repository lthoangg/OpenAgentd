/**
 * Vim mode's motion keys: they press the arrow, Home or End key into the
 * area in front, as Infinitary's move commands do, so each area's own
 * arrow handling answers (the sidebar row walker, a tablist's arrow keys,
 * the transcript's three-line scroll).
 *
 * The area in front is the focused ``data-focus-region``, else the
 * transcript. A key is dispatched on the focused element inside that area
 * (so a row, tab or widget sees it first), else on the area itself.
 *
 * The preview page runs on another origin, so a synthetic arrow cannot
 * reach its document. When that page is the dock's content, j and k ask its
 * registered target to scroll three lines; when the preview frame itself is
 * focused, gg/G ask it to go to the top or bottom instead; a control in the
 * dock keeps its own Home and End.
 */
import { VIM_SCROLL_LINES } from './scroll-step'
import { vimPreviewTarget } from './vim-preview'

export type VimMotionKey = 'ArrowDown' | 'ArrowUp' | 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End'

/** The focused area and the element a key pressed there would target. */
export function activeArea(): { region: HTMLElement; target: Element } | null {
  const active = document.activeElement
  const focused = active instanceof Element ? active.closest<HTMLElement>('[data-focus-region]') : null
  const region = focused ?? document.querySelector<HTMLElement>('[data-focus-region="transcript"]')
  if (!region) return null
  const target = active instanceof Element && active !== region && region.contains(active) ? active : region
  return { region, target }
}

/** Press the mapped arrow, Home or End key into the area in front. */
export function pressIntoArea(key: VimMotionKey): boolean {
  const area = activeArea()
  if (!area) return false
  const preview = vimPreviewTarget()
  if (preview && area.region.getAttribute('data-focus-region') === 'dock' && (key === 'ArrowDown' || key === 'ArrowUp')) {
    preview.scrollByLines((key === 'ArrowDown' ? 1 : -1) * VIM_SCROLL_LINES)
    return true
  }
  if (preview && area.target instanceof HTMLIFrameElement && (key === 'Home' || key === 'End')) {
    preview.scrollToEdge(key === 'Home' ? 'top' : 'bottom')
    return true
  }
  area.target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  return true
}

/** Put focus in the composer so the next keys are words. */
export function focusComposer(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('focus-chat-input'))
}
