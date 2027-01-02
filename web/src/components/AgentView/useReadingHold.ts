/**
 * Holds what the reader is looking at still while the transcript above it
 * changes height: an image or a video that loads, a late highlight, earlier
 * turns landing, rows drawn again (``useTranscriptWindow``).
 *
 * The browser's own scroll anchoring is off (index.css): WebKit's missed some
 * changes and applied others on top of ours, jumps of hundreds of px. This
 * hook remembers the element at the top of the view and where it is in the
 * content; when that place moves by ``dy``, the view does. The place in the
 * content, not on screen: what the reader scrolled meanwhile stays theirs.
 *
 * Empty room above the reader gives way first, so nothing on screen moves
 * and ``scrollTop`` is not written: the box standing for turns that are not
 * drawn (``TranscriptRows``; its height is mostly a guess, and is worked out
 * afresh whenever the drawn rows change), then, on touch, the runway kept
 * above the first turn. A box that stood for more than its turns turned out
 * to need leaves the difference to the runway.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { blockElement, contentTop, readingElement } from './transcript-dom'

export const isTouch = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches

interface Reading {
  el: HTMLElement
  top: number
  /** Its block, for when the element is drawn anew. */
  blockId: string | undefined
  blockTop: number
}

interface Options {
  scrollRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
  sessionId: string | undefined
  /** The transcript has rows. */
  active: boolean
  /** Following the live end: the end is what stays put. */
  isFollowing: () => boolean
}

export function useReadingHold({ scrollRef, contentRef, sessionId, active, isFollowing }: Options) {
  const [touch] = useState(isTouch)
  const readingRef = useRef<Reading | null>(null)
  const runwayRef = useRef<HTMLDivElement>(null)

  /** The runway's height; its inline style is the record, so a remount resets it. */
  const runwayPx = useCallback(() => parseFloat(runwayRef.current?.style.height ?? '') || 0, [])

  /** Remember what is at the top of the view, and where. */
  const note = useCallback(() => {
    const root = scrollRef.current
    const found = root ? readingElement(root) : null
    readingRef.current = root && found
      ? { el: found.el, top: contentTop(root, found.el), blockId: found.block.dataset.blockId, blockTop: contentTop(root, found.block) }
      : null
  }, [scrollRef])

  /**
   * Make up for what changed above the reader since ``note``; false when
   * what they were reading is no longer in the page.
   */
  const correct = useCallback((): boolean => {
    const root = scrollRef.current
    const reading = readingRef.current
    if (!root || !reading) return false
    let dy: number
    if (reading.el.isConnected) dy = contentTop(root, reading.el) - reading.top
    else {
      const block = reading.blockId === undefined ? undefined : blockElement(root, reading.blockId)
      if (!block) return false
      dy = contentTop(root, block) - reading.blockTop
    }
    if (Math.abs(dy) >= 1) {
      // Only room that is there gives way; the runway may also take on what
      // went, and is trimmed at rest (``setRunway``).
      for (const room of [root.querySelector<HTMLElement>('[data-window-rows] > [data-window-spacer="before"]'), runwayRef.current]) {
        const height = parseFloat(room?.style.height ?? '') || 0
        if (!room || (height <= 0 && !(dy < 0 && room === runwayRef.current))) continue
        const taken = Math.min(dy, height)
        room.style.height = `${height - taken}px`
        dy -= taken
      }
      if (Math.abs(dy) >= 1) root.scrollTop += dy
    }
    note()
    return true
  }, [note, scrollRef])

  /**
   * Size the runway, the view kept where it is; one that shows nothing but
   * the runway (a fling outran a slow page) comes back to the first turn.
   * Only at rest: it writes ``scrollTop``.
   */
  const setRunway = useCallback((px: number) => {
    const root = scrollRef.current
    const el = runwayRef.current
    if (!root || !el) return
    const next = Math.max(0, Math.round(px))
    const dy = next - runwayPx()
    const top = root.scrollTop + dy
    const blank = next - top >= root.clientHeight && next > 0
    if (dy === 0 && !blank) return
    el.style.height = `${next}px`
    root.scrollTop = blank ? next - root.clientHeight / 2 : top
    note()
  }, [note, runwayPx, scrollRef])

  useEffect(() => {
    const root = scrollRef.current
    const content = contentRef.current
    if (!active || !root || !content) return
    readingRef.current = null
    note()
    // A change may land between the last look and this scroll event: make up
    // for it before looking again, or it is lost.
    const look = () => {
      if (isFollowing() || !correct()) note()
    }
    root.addEventListener('scroll', look, { passive: true })
    // Runs after layout and before paint, so the change is never seen.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(look) : null
    observer?.observe(content)
    return () => {
      root.removeEventListener('scroll', look)
      observer?.disconnect()
    }
  }, [active, contentRef, correct, isFollowing, note, scrollRef, sessionId])

  return { touch, runwayRef, runwayPx, setRunway, note, correct }
}
