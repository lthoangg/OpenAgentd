import { useRef, type ReactNode, type UIEvent } from 'react'
import { PullToRefresh } from '@/components/phone/PullToRefresh'
import { GapScrollbar } from '@/components/stage/GapScrollbar'

/**
 * The sessions scroller: Pinned, Needs you and the sessions (under a header
 * that sticks) scroll together. On the phone's Sessions screen (``page``) it
 * is a ``PullToRefresh``, which is itself the scroll container. It is only
 * mounted while search is closed, so a pull can never start under a search.
 * On the desktop stage its scrollbar sits in the gap beside the sidebar
 * (``GapScrollbar``).
 */
export function SidebarScroller({
  page,
  onRefresh,
  onReveal,
  onScroll,
  children,
}: {
  page: boolean
  /** Reload what the list shows; the spinner turns until it settles. */
  onRefresh: () => Promise<unknown>
  /** The page: a pull asked for what waits above the list (the search field). */
  onReveal?: () => void
  onScroll?: (event: UIEvent<HTMLElement>) => void
  children: ReactNode
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  if (!page) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} data-sidebar-scroller="" className="oa-gap-scroll flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
          {children}
        </div>
        <GapScrollbar scrollRef={scrollRef} />
      </div>
    )
  }
  return (
    <PullToRefresh data-sidebar-scroller="" className="min-h-0 flex-1 overflow-x-hidden" onRefresh={onRefresh} onReveal={onReveal} onScroll={onScroll}>
      {children}
    </PullToRefresh>
  )
}
