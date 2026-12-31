/**
 * Textarea autosize state for InputComposer — height-to-content resizing capped at
 * six lines (``composerMaxHeight``), and past that the desktop scroll thumb and
 * the scroll that follows a caret placed by code (``placeCaret``).
 *
 * Kept in a separate module (not `.tsx`) so InputComposer.tsx stays HMR-friendly
 * under react-refresh and its render tree stays focused on layout/markup.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

/** Fallback cap in px, where the CSS max-height does not resolve to px. */
const MAX_TEXTAREA_HEIGHT = 120
/** The box grows to six lines, then it scrolls inside. */
const COMPOSER_MAX_LINES = 6

/** The textarea's (and its mirror's) CSS max-height. */
export function composerMaxHeight(): string {
  return `${COMPOSER_MAX_LINES}lh`
}

/** The cap ``resize()`` honours: the element's resolved CSS max-height. */
function maxHeightOf(el: HTMLElement): number {
  const value = getComputedStyle(el).maxHeight
  return value.endsWith('px') ? parseFloat(value) : MAX_TEXTAREA_HEIGHT
}

/** The view of a draft taller than its box, as fractions of the draft's height. */
interface ComposerScrollThumb {
  top: number
  height: number
}

function sameThumb(a: ComposerScrollThumb | null, b: ComposerScrollThumb | null): boolean {
  if (a === null || b === null) return a === b
  return Math.abs(a.top - b.top) < 1e-4 && Math.abs(a.height - b.height) < 1e-4
}

/**
 * Where the box's own scroll stands while the draft is taller than the box;
 * null while it fits, or when ``enabled`` is off. The box hides its
 * scrollbar (it would narrow the text under the overlay mirror), so the
 * desktop composer draws this beside the text instead.
 */
export function useComposerScrollThumb(
  textareaRef: React.RefObject<HTMLTextAreaElement | null>,
  enabled: boolean,
  value: string,
): ComposerScrollThumb | null {
  const [thumb, setThumb] = useState<ComposerScrollThumb | null>(null)
  const measure = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    const { scrollHeight, clientHeight, scrollTop } = el
    const next = scrollHeight > clientHeight + 1 ? { top: scrollTop / scrollHeight, height: clientHeight / scrollHeight } : null
    setThumb((current) => (sameThumb(current, next) ? current : next))
  }, [textareaRef])

  useEffect(() => {
    const el = textareaRef.current
    if (!el || !enabled) return
    el.addEventListener('scroll', measure, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(el)
    return () => {
      el.removeEventListener('scroll', measure)
      observer?.disconnect()
    }
  }, [enabled, measure, textareaRef])

  // A keystroke changes the draft's height in the autosize frame: measure
  // the frame after (requested later, so it runs after the resize).
  useEffect(() => {
    if (!enabled) return
    const id = requestAnimationFrame(measure)
    return () => cancelAnimationFrame(id)
  }, [enabled, measure, value])

  return enabled ? thumb : null
}

/**
 * Scrolls the box so the line holding ``caret`` is in view. A browser does it
 * for typed text only: after a value set by code Chromium stays where it was
 * and WebKit goes back to the top. The line is measured in the overlay
 * mirror, which wraps the same text the same way.
 */
function revealCaret(el: HTMLTextAreaElement, caret: number) {
  if (el.scrollHeight <= el.clientHeight + 1) return
  const mirror = el.parentElement?.querySelector<HTMLElement>('[data-composer-mirror]')
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight)
  if (!mirror || !lineHeight) return
  // A line break has no box of its own to measure: take the last character
  // before the breaks, then count them.
  let last = caret - 1
  while (last >= 0 && el.value[last] === '\n') last--
  let top = (caret - 1 - last) * lineHeight
  if (last >= 0) {
    const walker = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode() as Text | null
    let offset = last
    while (node && offset >= node.length) {
      offset -= node.length
      node = walker.nextNode() as Text | null
    }
    if (!node) return
    const range = document.createRange()
    range.setStart(node, offset)
    range.setEnd(node, offset + 1)
    const box = range.getBoundingClientRect()
    top += (box.top + box.bottom - lineHeight) / 2 - mirror.getBoundingClientRect().top + mirror.scrollTop
  }
  el.scrollTop = Math.max(Math.min(el.scrollTop, top), top + lineHeight - el.clientHeight)
}

export function useTextareaAutosize(textareaRef: React.RefObject<HTMLTextAreaElement | null>) {
  const resizeFrameRef = useRef<number | null>(null)

  const resize = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    // Measuring collapses the box, which grows the docked transcript above it;
    // the browser clamps its scrollTop and keeps the clamp. Put it back.
    const scroller = el.closest('main')?.querySelector<HTMLElement>('.oa-chat-scroll')
    const scrollTop = scroller?.scrollTop ?? 0
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, maxHeightOf(el))}px`
    if (scroller && scroller.scrollTop !== scrollTop) scroller.scrollTop = scrollTop
  }, [textareaRef])

  /** Put the caret at ``at`` after code changed the text, once React has rendered it. */
  const placeCaret = useCallback((at: number) => {
    const el = textareaRef.current
    if (!el) return
    el.setSelectionRange(at, at)
    resize()
    revealCaret(el, at)
  }, [resize, textareaRef])

  /** Coalesce per-keystroke resize requests into one rAF-batched measure. */
  const scheduleResize = useCallback(() => {
    if (resizeFrameRef.current != null) return
    resizeFrameRef.current = requestAnimationFrame(() => {
      resizeFrameRef.current = null
      resize()
    })
  }, [resize])

  useEffect(() => {
    return () => {
      if (resizeFrameRef.current != null) cancelAnimationFrame(resizeFrameRef.current)
    }
  }, [])

  // The text takes other lines without a keystroke when the box gets another
  // width (the canvas opens) or the text another size (Settings, or iOS's own).
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    const textSize = new MutationObserver(scheduleResize)
    textSize.observe(document.documentElement, { attributes: true, attributeFilter: ['data-text-size', 'style'] })
    let width = el.clientWidth
    const box = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      // Its own height changes too, from the resize this asks for.
      if (el.clientWidth === width) return
      width = el.clientWidth
      scheduleResize()
    })
    box?.observe(el)
    return () => {
      textSize.disconnect()
      box?.disconnect()
    }
  }, [scheduleResize, textareaRef])

  // Recalculate the textarea height after the browser's next layout pass.
  // Double-rAF: the outer frame fires after React's paint; the inner frame
  // fires after the browser's subsequent layout pass, by which point any
  // parent expand animation (e.g. FloatingInputComposer minimized→expanded
  // Framer spring) has had a frame to reach its final width. Measuring
  // scrollHeight at the wrong narrow width would lock the textarea at
  // 1-line height. Runs ``andThen`` after the resize; returns a cancel
  // function for effects that may re-fire before the frames elapse.
  const resizeAfterLayout = useCallback((andThen?: () => void): (() => void) => {
    let innerId = 0
    const outerId = requestAnimationFrame(() => {
      innerId = requestAnimationFrame(() => {
        resize()
        andThen?.()
      })
    })
    return () => {
      cancelAnimationFrame(outerId)
      cancelAnimationFrame(innerId)
    }
  }, [resize])

  /**
   * Reset the visible height synchronously (used right after submit). On
   * mobile the send button keeps the composer mounted, so waiting for the
   * next animation frame would leave the now-empty textarea at its old
   * multiline height for a frame (and can look stuck if a pending input
   * resize measures first). A follow-up rAF re-measures properly.
   */
  const resetHeightNow = useCallback(() => {
    if (resizeFrameRef.current != null) {
      cancelAnimationFrame(resizeFrameRef.current)
      resizeFrameRef.current = null
    }
    const el = textareaRef.current
    if (el) el.style.height = 'auto'
    requestAnimationFrame(resize)
  }, [resize, textareaRef])

  return {
    resize,
    placeCaret,
    scheduleResize,
    resizeAfterLayout,
    resetHeightNow,
  }
}
