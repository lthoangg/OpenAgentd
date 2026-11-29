/**
 * A long list of lines (a file's source, a diff's rows) that draws only the
 * rows near the visible part of its scroll container.
 *
 * Up to ``WINDOW_MIN_ROWS`` rows every row is drawn, so a short file keeps
 * the browser's own find-in-page and select-all. Above that the rows come
 * from ``@tanstack/react-virtual``: heights are estimated, then measured as
 * rows appear (wrapped lines are taller), and spacers above and below keep
 * the scroll height right.
 *
 * The list need not be the scroll container's only content (a commit shows
 * several diffs in one scroller, a notice can sit above a diff): the scroll
 * position is measured from the list's own top edge, and a jump adds the
 * list's place in the scroller back.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

/** Lists this long or shorter draw every row. */
export const WINDOW_MIN_ROWS = 400
/** Rows drawn beyond each edge of the visible part. */
const OVERSCAN = 20
/** Rows drawn before the scroll container is known (first frame, tests). */
const FIRST_ROWS = 60

export interface LineWindowHandle {
  /** Bring rows ``first``..``last`` (0-based) to the middle of the scroller. */
  reveal(first: number, last?: number): void
}

/**
 * Draws row ``index``. The row's root element must carry
 * ``data-index={index}`` and, when ``measure`` is given, ``ref={measure}``.
 */
export type RenderRow = (index: number, measure: ((el: Element | null) => void) | undefined) => ReactNode

/** The nearest ancestor that scrolls vertically. */
export function scrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null
  while (node) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === 'auto' || overflowY === 'scroll') return node
    node = node.parentElement
  }
  return null
}

/**
 * Vertically centre ``el`` (through ``last``, for a range) inside its nearest
 * scroll container only; a range taller than the container shows its top.
 * ``scrollIntoView`` also scrolls every other ancestor, including
 * ``overflow: hidden`` shells, which shifts the whole workbench out of view
 * with no way to scroll it back.
 */
export function centerInScrollContainer(el: HTMLElement, last: HTMLElement = el) {
  const container = scrollParent(el)
  if (!container) return
  const top = el.getBoundingClientRect().top
  const height = last.getBoundingClientRect().bottom - top
  const offset = top - container.getBoundingClientRect().top
  container.scrollTop += offset - Math.max(0, (container.clientHeight - height) / 2)
}

export function LineWindow({ count, estimateSize, renderRow, handle, className, style }: {
  count: number
  /** Height in px of a one-line row, before it is measured. */
  estimateSize: number
  renderRow: RenderRow
  handle?: Ref<LineWindowHandle>
  className?: string
  style?: React.CSSProperties
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const windowed = count > WINDOW_MIN_ROWS
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setScroller(windowed ? scrollParent(listRef.current) : null)
  }, [windowed])

  // The virtualizer returns fresh functions each render, which the React
  // Compiler cannot memoize: it skips this component, which is what we want.
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer<HTMLElement, Element>({
    count,
    enabled: windowed && scroller !== null,
    getScrollElement: () => scroller,
    estimateSize: () => estimateSize,
    overscan: OVERSCAN,
    // How far the list's top is above the top of the visible part.
    observeElementOffset: (instance, report) => {
      const el = instance.scrollElement
      const list = listRef.current
      if (!el || !list) return
      const offset = () => el.getBoundingClientRect().top - list.getBoundingClientRect().top
      let settle = 0
      const onScroll = () => {
        report(offset(), true)
        window.clearTimeout(settle)
        settle = window.setTimeout(() => report(offset(), false), 150)
      }
      report(offset(), false)
      el.addEventListener('scroll', onScroll, { passive: true })
      return () => {
        window.clearTimeout(settle)
        el.removeEventListener('scroll', onScroll)
      }
    },
    scrollToFn: (offset, { adjustments = 0, behavior }, instance) => {
      const el = instance.scrollElement
      const list = listRef.current
      if (!el || !list) return
      const listTop = list.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
      el.scrollTo({ top: offset + adjustments + listTop, behavior })
    },
  })

  // A reveal asked for before the scroller is known waits for it.
  const pendingReveal = useRef<number | null>(null)
  useEffect(() => {
    const index = pendingReveal.current
    if (scroller === null || index === null) return
    pendingReveal.current = null
    const frame = requestAnimationFrame(() => virtualizer.scrollToIndex(index, { align: 'center' }))
    return () => cancelAnimationFrame(frame)
  }, [scroller, virtualizer])

  useImperativeHandle(handle, () => ({
    reveal(first, last = first) {
      if (windowed) {
        if (virtualizer.scrollElement) virtualizer.scrollToIndex(first, { align: 'center' })
        else pendingReveal.current = first
        return
      }
      const row = (index: number) => listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)
      const top = row(first)
      if (top) centerInScrollContainer(top, row(last) ?? top)
    },
  }), [windowed, virtualizer])

  const rows: ReactNode[] = []
  let before = 0
  let after = 0
  const items = windowed && scroller !== null ? virtualizer.getVirtualItems() : []
  if (items.length > 0) {
    for (const item of items) rows.push(renderRow(item.index, virtualizer.measureElement))
    before = items[0].start
    after = virtualizer.getTotalSize() - items[items.length - 1].end
  } else {
    const drawn = windowed ? Math.min(count, FIRST_ROWS) : count
    for (let index = 0; index < drawn; index++) rows.push(renderRow(index, undefined))
    after = (count - drawn) * estimateSize
  }
  return (
    <div
      ref={listRef}
      data-line-window={windowed ? 'windowed' : 'all'}
      className={className}
      style={{ ...style, paddingTop: before || undefined, paddingBottom: after || undefined }}
    >
      {rows}
    </div>
  )
}
