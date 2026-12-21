/**
 * useEdgeBack — the phone's one back swipe: a drag from the left screen edge
 * that pulls the page on top off to the right, as UINavigationController's.
 * ``PhoneStack`` uses it for its pushed page, and the canvas page uses it the
 * same way, so every page on a phone goes back by the same gesture.
 *
 * The page follows the finger exactly (``driver.set`` writes the DOM, so
 * nothing re-renders per frame) and on release springs on with the finger's
 * speed: past a third of the width or a flick goes back, otherwise the page
 * springs back.
 *
 * Only touches that start on the page's own DOM count. React sends a portal's
 * events up the component tree, so without that check a swipe inside a sheet
 * or alert opened from the page would go back behind it.
 */
import { useRef, type TouchEvent } from 'react'

/** px from the left screen edge where a back swipe may start (iOS: ~20). */
export const EDGE_ZONE = 24
/** px of travel before the axis locks. */
export const AXIS_LOCK_SLOP = 8
/** Horizontal travel must beat vertical by this much to be a back swipe. */
export const HORIZONTAL_DOMINANCE = 1.5
/** Fraction of the width past which a slow release commits. */
export const COMMIT_FRACTION = 1 / 3
/** px/ms: a flick this fast commits whatever the distance. */
export const FLING_VELOCITY = 0.5
/** A flick still needs this much travel, so a tap's jitter never commits. */
export const FLING_MIN_DISTANCE = 32

/** Moves the page: progress 1 is on screen, 0 gone to the right. */
export interface EdgeBackDriver {
  set: (progress: number) => void
  /** Spring to ``goal``, starting at ``velocity`` (progress per second). */
  settle: (goal: number, velocity: number) => void
}

export interface EdgeDrag {
  startX: number
  startY: number
  width: number
  axis: 'pending' | 'x' | 'y'
  dx: number
  lastX: number
  lastT: number
  velocity: number
}

/**
 * Whether a touch belongs to ``surface``: it started on its own DOM (not in a
 * portal it rendered) and not on something that owns its own horizontal drag.
 * Only a ``data-swipe-ignore`` inside the surface counts: a stack inside a
 * sheet (Settings) sits under the sheet's own mark and must still go back.
 */
export function touchOwnedBy(surface: Element, target: EventTarget | null): boolean {
  if (!(target instanceof Node) || !surface.contains(target)) return false
  const element = target instanceof Element ? target : target.parentElement
  const ignored = element?.closest('[data-swipe-ignore], input[type="range"]')
  return !ignored || !surface.contains(ignored)
}

export function startDrag(x: number, y: number, width: number, t: number): EdgeDrag {
  return { startX: x, startY: y, width, axis: 'pending', dx: 0, lastX: x, lastT: t, velocity: 0 }
}

/**
 * Track one move of ``drag``; ``dx`` is the travel in the gesture's direction.
 * Returns false while the axis is undecided or once it locked vertical.
 */
export function trackDrag(drag: EdgeDrag, x: number, dx: number, dy: number, t: number, direction: 1 | -1): boolean {
  if (drag.axis === 'y') return false
  if (drag.axis === 'pending') {
    if (Math.hypot(dx, dy) < AXIS_LOCK_SLOP) return false
    drag.axis = dx > 0 && Math.abs(dx) > HORIZONTAL_DOMINANCE * Math.abs(dy) ? 'x' : 'y'
    if (drag.axis === 'y') return false
  }
  const dt = t - drag.lastT
  if (dt > 0) drag.velocity = (direction * (x - drag.lastX)) / dt
  drag.lastX = x
  drag.lastT = t
  drag.dx = Math.max(0, dx)
  return true
}

/** A release that commits: a flick, or past a third of the width. */
export function dragCommits(drag: EdgeDrag): boolean {
  const flung = drag.velocity > FLING_VELOCITY && drag.dx > FLING_MIN_DISTANCE
  return flung || drag.dx > drag.width * COMMIT_FRACTION
}

export function useEdgeBack({ enabled, driver, onBack }: { enabled: boolean; driver: EdgeBackDriver; onBack: () => void }) {
  const drag = useRef<EdgeDrag | null>(null)

  const onTouchStart = (event: TouchEvent<HTMLElement>) => {
    drag.current = null
    if (!enabled || event.touches.length !== 1) return
    const touch = event.touches[0]
    if (touch.clientX > EDGE_ZONE || !touchOwnedBy(event.currentTarget, event.target)) return
    const width = event.currentTarget.getBoundingClientRect().width || window.innerWidth
    drag.current = startDrag(touch.clientX, touch.clientY, width, event.timeStamp)
  }

  const onTouchMove = (event: TouchEvent<HTMLElement>) => {
    const state = drag.current
    if (!state) return
    if (event.touches.length !== 1) {
      onTouchCancel()
      return
    }
    const touch = event.touches[0]
    if (!trackDrag(state, touch.clientX, touch.clientX - state.startX, touch.clientY - state.startY, event.timeStamp, 1)) return
    driver.set(1 - state.dx / state.width)
  }

  const onTouchEnd = () => {
    const state = drag.current
    drag.current = null
    if (!state || state.axis !== 'x') return
    // px/ms of the finger → progress/s of the page (rightwards lowers it).
    const velocity = (-state.velocity * 1000) / state.width
    if (dragCommits(state)) {
      driver.settle(0, velocity)
      onBack()
    } else {
      driver.settle(1, velocity)
    }
  }

  const onTouchCancel = () => {
    const state = drag.current
    drag.current = null
    if (state?.axis === 'x') driver.settle(1, 0)
  }

  return {
    /** The gesture in progress; ``axis === 'x'`` while the finger drags the page. */
    dragRef: drag,
    handlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel },
  }
}
