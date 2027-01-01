/**
 * Whether a hint would only repeat what its element already shows in full.
 * Both hint layers (ui/tooltip, ui/title-tooltip) ask it as they open, so a
 * name gets a hint only once it is cut.
 */

/** Rounding of a fractional width; a glyph taller than its line. */
const CUT_X = 1
const CUT_Y = 4

const plain = (text: string) => text.replace(/\s+/g, ' ').trim()

function visibleText(el: Element): string {
  let text = ''
  for (const node of el.childNodes) {
    if (node instanceof Text) text += node.data
    else if (node instanceof Element && !node.classList.contains('sr-only')) text += visibleText(node)
  }
  return text
}

const isCut = (el: Element) => el.scrollWidth > el.clientWidth + CUT_X || el.scrollHeight > el.clientHeight + CUT_Y

export function repeatsVisibleText(el: Element, hint: string): boolean {
  if (plain(visibleText(el)) !== plain(hint)) return false
  // An inline element has no box to measure (0 by 0), so it is never "cut":
  // the one that clips it is, here or just outside.
  const boxes = [el.parentElement, el, ...el.querySelectorAll(':not(.sr-only)')]
  return !boxes.some((box) => box !== null && box.clientWidth > 0 && isCut(box))
}
