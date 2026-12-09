/**
 * GapScrollbar — a plain scrollbar for a scroller on the desktop stage, in
 * the gap right of its panel (``GapRail``): the thumb only, slim as the
 * app's native bars, with the gap's width to grab. The scroller hides its
 * native bar there (``.oa-gap-scroll`` in index.css); off the stage it
 * keeps it and this renders nothing.
 *
 * Pointer-only and hidden from assistive tech: the scroller still scrolls
 * with the wheel, the keyboard and focus.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject, type WheelEvent as ReactWheelEvent } from 'react'

import { cn } from '@/lib/utils'
import { GapRail } from './GapRail'

/** The thumb never gets shorter than this, so it stays grabbable over a long list. */
const MIN_THUMB = '1.5rem'

interface View {
  /** Thumb offset and size as fractions of the rail. */
  top: number
  height: number
}

export function GapScrollbar({ scrollRef }: { scrollRef: RefObject<HTMLElement | null> }) {
  const railRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View | null>(null)
  const [dragging, setDragging] = useState(false)
  /** The pointer's offset from the thumb's top, and the scroll it started at. */
  const grab = useRef<{ y: number; scrollTop: number } | null>(null)

  useEffect(() => {
    const root = scrollRef.current
    if (!root) return
    const sync = () => {
      const { scrollHeight, clientHeight, scrollTop } = root
      const next = scrollHeight > clientHeight + 1 ? { top: scrollTop / scrollHeight, height: clientHeight / scrollHeight } : null
      setView((current) => (current && next && current.top === next.top && current.height === next.height ? current : next))
    }
    sync()
    root.addEventListener('scroll', sync, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    observer?.observe(root)
    for (const child of root.children) observer?.observe(child)
    // Rows come and go (a fold opening, a new session): watch the list too.
    const mutation = typeof MutationObserver === 'undefined' ? null : new MutationObserver(sync)
    mutation?.observe(root, { childList: true, subtree: true })
    return () => {
      root.removeEventListener('scroll', sync)
      observer?.disconnect()
      mutation?.disconnect()
    }
  }, [scrollRef])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const root = scrollRef.current
    if (event.button !== 0 || !root) return
    grab.current = { y: event.clientY, scrollTop: root.scrollTop }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    event.preventDefault()
    setDragging(true)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const root = scrollRef.current
    const rail = railRef.current?.getBoundingClientRect()
    if (!root || !rail || rail.height <= 0 || !grab.current) return
    // The thumb moves with the pointer: a rail's height is the whole list.
    root.scrollTop = grab.current.scrollTop + ((event.clientY - grab.current.y) / rail.height) * root.scrollHeight
  }

  const endDrag = () => {
    grab.current = null
    setDragging(false)
  }

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    const root = scrollRef.current
    if (!root) return
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientHeight : 1
    root.scrollTop += event.deltaY * unit
  }

  if (!view) return null

  return (
    <GapRail railRef={railRef} aria-hidden="true" data-gap-scrollbar="" className="touch-none select-none">
      <div
        data-gap-scrollbar-thumb=""
        className={cn(
          'pointer-events-auto absolute left-1/2 w-1.25 -translate-x-1/2 rounded-full bg-(--color-border) transition-opacity duration-(--motion-fast) hover:bg-(--color-text-muted)',
          // As slim as the native bars; its ::before is the gap's width to grab.
          'before:absolute before:inset-y-0 before:left-1/2 before:w-2 before:-translate-x-1/2',
          dragging ? 'bg-(--color-text-muted) opacity-100' : 'opacity-0 group-data-hover/rail:opacity-100',
        )}
        style={{
          top: `calc(min(${view.top * 100}%, 100% - max(${view.height * 100}%, ${MIN_THUMB})))`,
          height: `max(${view.height * 100}%, ${MIN_THUMB})`,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onWheel={onWheel}
      />
    </GapRail>
  )
}
