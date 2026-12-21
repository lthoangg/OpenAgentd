/**
 * Vim mode's three-line scroll step for the scrollers the app owns: the
 * transcript, the file and diff viewers, and the dock's other scrolling views.
 * The preview page runs on its own origin and computes its own line height
 * there; it takes only this line count.
 */
export const VIM_SCROLL_LINES = 3

/** One text line in px: computed line-height, else 1.5 × font-size, else 16. */
function lineHeightPx(el: HTMLElement): number {
  const style = getComputedStyle(el)
  const line = Number.parseFloat(style.lineHeight)
  if (Number.isFinite(line) && line > 0) return line
  const size = Number.parseFloat(style.fontSize)
  return Number.isFinite(size) && size > 0 ? size * 1.5 : 16
}

/** Scroll ``el`` by ``lines`` text lines (negative up), clamped to its range. */
export function scrollByLines(el: HTMLElement, lines: number): void {
  const max = Math.max(0, el.scrollHeight - el.clientHeight)
  el.scrollTop = Math.max(0, Math.min(el.scrollTop + lineHeightPx(el) * lines, max))
}
