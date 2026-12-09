/**
 * "Select text" on an agent's reply (touch only).
 *
 * On touch a reply's text is kept out of the system's selection
 * (``index.css``: ``[data-reply-surface]:not([data-selecting])``), so a long
 * press opens the reply's sheet instead of starting a selection. Select text
 * sets ``data-selecting`` on the reply, which makes its text selectable with
 * the system callout again, and selects all of its prose with a DOM range.
 * WKWebView and Chrome then draw their own handles and callout (Copy, Look
 * Up, Share) on that selection, and a long press on a word selects it the
 * system's way. Nothing is rebuilt or copied out of the page, so what is
 * selected is what the reply shows.
 *
 * It ends when the selection is cleared or leaves the reply (a tap
 * elsewhere), and the reply goes back to its long press.
 */

const SELECTING = 'data-selecting'

/** The reply is in Select text: its long press is the system's. */
export function isSelectingReply(surface: Element | null | undefined): boolean {
  return Boolean(surface?.hasAttribute(SELECTING))
}

/** Turn on selection for ``surface`` and select its prose (all its text when it has none). */
export function selectReply(surface: Element): void {
  const selection = window.getSelection()
  if (!selection) return
  surface.setAttribute(SELECTING, '')
  const prose = surface.querySelectorAll('.oa-prose')
  const range = document.createRange()
  if (prose.length > 0) {
    range.setStartBefore(prose[0])
    range.setEndAfter(prose[prose.length - 1])
  } else {
    range.selectNodeContents(surface)
  }
  selection.removeAllRanges()
  selection.addRange(range)
  const end = () => {
    const current = window.getSelection()
    const inside = current && current.rangeCount > 0 && !current.isCollapsed && surface.contains(current.getRangeAt(0).commonAncestorContainer)
    if (inside && surface.isConnected) return
    surface.removeAttribute(SELECTING)
    document.removeEventListener('selectionchange', end)
  }
  document.addEventListener('selectionchange', end)
}
