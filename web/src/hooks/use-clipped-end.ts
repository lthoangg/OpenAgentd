/**
 * A sideways scroller (a table, a code block) that says what its edges hide:
 * ``data-clipped-end`` while there is more to the right, which index.css fades,
 * and a tab stop while it scrolls at all, so the arrow keys can reach the rest.
 * Attributes, not state: a scroll never renders anything.
 */
import { useEffect, type RefObject } from 'react'

export function useClippedEnd(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const scroller = ref.current
    if (!scroller) return
    const sync = () => {
      const hidden = scroller.scrollWidth - scroller.clientWidth
      scroller.toggleAttribute('data-clipped-end', hidden - scroller.scrollLeft > 1)
      if (hidden > 1) scroller.tabIndex = 0
      else scroller.removeAttribute('tabindex')
    }
    sync()
    scroller.addEventListener('scroll', sync, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    observer?.observe(scroller)
    if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild)
    return () => {
      scroller.removeEventListener('scroll', sync)
      observer?.disconnect()
    }
  }, [ref])
}
