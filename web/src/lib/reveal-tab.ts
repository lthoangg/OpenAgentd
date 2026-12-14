/**
 * Brings an element into view by scrolling its own scroller, and nothing
 * else: a Review panel tab in its strip (``revealTab``), a list item at the
 * top of its list (``revealAtStart``). Not ``scrollIntoView``: that scrolls every ancestor too,
 * ``overflow: hidden`` ones included. A phone's closed Review panel is
 * parked beside the screen, so showing its open tab scrolled ``<body>`` and
 * slid the whole app sideways, with no way to scroll it back.
 */
export function revealTab(tab: HTMLElement | undefined): void {
  const strip = tab?.closest<HTMLElement>('[data-dock-tab-scroller]')
  if (!tab || !strip) return
  const view = strip.getBoundingClientRect()
  const box = tab.getBoundingClientRect()
  if (box.left < view.left) strip.scrollLeft -= view.left - box.left
  else if (box.right > view.right) strip.scrollLeft += box.right - view.right
}

/** Scrolls ``scroller`` so ``el`` sits at its top edge; no other element moves. */
export function revealAtStart(el: HTMLElement | null, scroller: HTMLElement | null): void {
  if (!el || !scroller) return
  scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top
}
