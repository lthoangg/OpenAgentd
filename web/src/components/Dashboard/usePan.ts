/**
 * Moving the whole Dashboard diagram, never one box: a drag that starts on
 * empty space (the dotted ground or a repository box's background, not a
 * card, a pill or a button) or the trackpad / scroll wheel shifts every
 * card, box and curve together. No zoom: text stays at its real size, so a
 * pinch (a wheel event with Control) is left to the browser. A press moves
 * nothing until it travels `PAN_THRESHOLD` px, so a click on the ground
 * stays a click. The diagram rests centred in the ground (along an axis it
 * fits in; from the top or left edge along one it overflows) and stays
 * centred as the window or the diagram changes size, until it is moved; Fit
 * centres it again.
 *
 * The offset (null while centred) lives in a ref and is written to the DOM
 * (no React state per pointer move), and in a module variable, so leaving
 * the Dashboard and coming back (⌘E, the sidebar row) finds it where it was
 * left.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

export interface Pan { x: number; y: number }
export interface Size { width: number; height: number }

/** How far a press travels before it pans. */
export const PAN_THRESHOLD = 4
/** How much of the diagram always stays on screen. */
const KEEP = 96
/** A wheel step in lines (Firefox), in pixels. */
const LINE_PX = 16
/** Where a press on these is the control's, not a pan. */
const NOT_GROUND = 'button, a, input, textarea, select, [role="menu"], [data-dashboard-session], [data-dashboard-node], [data-dashboard-peek]'

let remembered: Pan | null = null

/** Test seam: forget the remembered offset. */
export function resetRememberedPan(): void {
  remembered = null
}

/** The resting offset: `content` centred in `view` along each axis it fits in, else at its start. */
export function centrePan(content: Size, view: Size): Pan {
  return { x: Math.max(0, Math.round((view.width - content.width) / 2)), y: Math.max(0, Math.round((view.height - content.height) / 2)) }
}

/** `pan`, kept so at least `KEEP` px of the diagram stays in the view. */
export function clampPan(pan: Pan, content: Size, view: Size): Pan {
  const clamp = (v: number, size: number, room: number) => Math.min(Math.max(v, Math.min(0, KEEP - size)), Math.max(0, room - KEEP))
  return { x: clamp(pan.x, content.width, view.width), y: clamp(pan.y, content.height, view.height) }
}

/** The pan that brings `rect` (in the view's coordinates) fully into a view of `view`, with a margin. */
export function panToShow(pan: Pan, rect: { left: number; top: number; right: number; bottom: number }, view: Size, margin = 16): Pan {
  const shift = (lo: number, hi: number, room: number) => (lo < margin ? margin - lo : hi > room - margin ? Math.max(margin - lo, room - margin - hi) : 0)
  return { x: pan.x + shift(rect.left, rect.right, view.width), y: pan.y + shift(rect.top, rect.bottom, view.height) }
}

/** How long after opening or a resize the diagram holds still before changes glide. */
const SETTLE_MS = 400

/** Whether a change glides: not on opening, nor while `width` is changing. */
export function useGlide(width: number): boolean {
  const [settled, setSettled] = useState<number | null>(null)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(width), SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [width])
  return settled === width
}

export function usePan(viewRef: RefObject<HTMLElement | null>, planeRef: RefObject<HTMLElement | null>, enabled: boolean, gliding: boolean) {
  /** Where the user moved the diagram; null while it rests centred. */
  const pan = useRef<Pan | null>(remembered)
  /** Where it is drawn now. */
  const at = useRef<Pan>({ x: 0, y: 0 })
  const drag = useRef<{ id: number; x: number; y: number; from: Pan; moved: boolean } | null>(null)
  // `glide`: the diagram itself changed, so it moves with its cards. A drag or the wheel moves it at once.
  // Without `data-glide` both elements need `transition-none`: a duration alone animates every property.
  const apply = useCallback((next: Pan | null, glide = false) => {
    const view = viewRef.current
    const plane = planeRef.current
    if (!view || !plane) return
    const content = { width: plane.offsetWidth, height: plane.offsetHeight }
    const room = { width: view.clientWidth, height: view.clientHeight }
    const clamped = clampPan(next ?? centrePan(content, room), content, room)
    pan.current = next && clamped
    remembered = pan.current
    at.current = clamped
    for (const el of [view, plane]) el.toggleAttribute('data-glide', glide)
    plane.style.transform = `translate(${clamped.x}px, ${clamped.y}px)`
    view.style.backgroundPosition = `${clamped.x}px ${clamped.y}px`
  }, [viewRef, planeRef])
  // Every render may change the diagram's size: keep the offset in bounds
  // (and a resting diagram centred).
  useLayoutEffect(() => {
    if (enabled) apply(pan.current, gliding)
    else if (planeRef.current) planeRef.current.style.transform = ''
  })
  useEffect(() => {
    const view = viewRef.current
    if (!view || !enabled) return
    // The ground changing size without a render (a taller window) too.
    const observer = new ResizeObserver(() => apply(pan.current))
    observer.observe(view)
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? LINE_PX : 1
      const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX
      const dy = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY
      apply({ x: at.current.x - dx * unit, y: at.current.y - dy * unit })
    }
    view.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer.disconnect()
      view.removeEventListener('wheel', onWheel)
    }
  }, [apply, enabled, viewRef])

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!enabled || event.button !== 0 || (event.target as Element).closest(NOT_GROUND)) return
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: at.current, moved: false }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    const dx = event.clientX - d.x
    const dy = event.clientY - d.y
    if (!d.moved) {
      if (Math.hypot(dx, dy) < PAN_THRESHOLD) return
      d.moved = true
      event.currentTarget.setPointerCapture?.(event.pointerId)
      event.currentTarget.dataset.panning = ''
    }
    apply({ x: d.from.x + dx, y: d.from.y + dy })
  }
  /** Whether the press that just ended moved the diagram (its click is then not a click). */
  const end = (event: ReactPointerEvent<HTMLElement>): boolean => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return false
    drag.current = null
    delete event.currentTarget.dataset.panning
    return d.moved
  }
  const fit = useCallback(() => apply(null), [apply])
  /** Bring a focused element inside the plane into view. */
  const show = useCallback((element: Element) => {
    const view = viewRef.current
    if (!view) return
    const box = view.getBoundingClientRect()
    const r = element.getBoundingClientRect()
    const rect = { left: r.left - box.left, top: r.top - box.top, right: r.right - box.left, bottom: r.bottom - box.top }
    const next = panToShow(at.current, rect, { width: view.clientWidth, height: view.clientHeight })
    // Already in view: a centred diagram stays centred.
    if (next.x !== at.current.x || next.y !== at.current.y) apply(next)
  }, [apply, viewRef])
  return { onPointerDown, onPointerMove, end, fit, show }
}
