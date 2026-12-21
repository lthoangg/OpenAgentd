/**
 * The finger side of a phone sheet's pull, shared by ``BottomSheet`` and
 * ``AppOverlay``'s full-screen sheet: a pull on the content (once nothing
 * under the finger is scrolled down) or on the grab handle moves the sheet,
 * and the release closes it or springs it back. What a pull does to the
 * sheet is the caller's ``SheetDrag``.
 */
import { useEffect, useRef, type RefObject } from 'react'

/** Movement under this is still a tap, not a pull. */
const PULL_SLOP_PX = 6
/** A finger that rested this long before lifting has no release speed to carry. */
const VELOCITY_STALE_MS = 80

/** Tracks a finger's last two samples, for the release speed (px/s, positive down). */
export function velocityTracker() {
  let last = { y: 0, t: 0 }
  let previous = { y: 0, t: 0 }
  return {
    reset(y: number) {
      last = previous = { y, t: performance.now() }
    },
    push(y: number) {
      previous = last
      last = { y, t: performance.now() }
    },
    /** Zero when the finger rested before it lifted: nothing to carry. */
    velocity(): number {
      const dt = last.t - previous.t
      if (dt <= 0 || performance.now() - last.t > VELOCITY_STALE_MS) return 0
      return ((last.y - previous.y) / dt) * 1000
    },
  }
}

/** What a drag does to the sheet; ``BottomSheet`` owns the springs behind it. */
export interface SheetDrag {
  canExpand(): boolean
  begin(): void
  move(dy: number): void
  end(dy: number, velocity: number): void
  cancel(): void
  expand(): void
}

/**
 * A pull on the sheet's content moves the sheet: down to a lower detent, and
 * past the close distance (or on a flick) closes it; up, while a taller
 * detent is there, to that. Only when nothing between the finger and the sheet
 * is scrolled down: then the pull scrolls back up instead. Up in a sheet at
 * its tallest detent is the content's scroll.
 *
 * Touch events, not pointer events: once the browser takes a pan for
 * scrolling it cancels the pointer, so the rest of the pull would never be
 * heard. The listener is not passive, so the pull can keep the page from
 * scrolling. The wheel does the same step up for a pointer that scrolls.
 */
export function usePullToClose(
  bodyRef: RefObject<HTMLDivElement | null>,
  drag: SheetDrag,
  enabled: boolean,
) {
  useEffect(() => {
    const body = bodyRef.current
    if (!enabled || !body) return
    // 'pending': not yet a pull or a scroll; 'pull' moves the sheet; 'pass' leaves the gesture to the page.
    let mode: 'pending' | 'pull' | 'pass' = 'pass'
    let startX = 0
    let startY = 0
    let lastY = 0
    const speed = velocityTracker()

    const scrolledAbove = (target: EventTarget | null) => {
      for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
        if (el.scrollTop > 0) return true
        if (el === body) break
      }
      return false
    }

    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (event.touches.length !== 1 || !touch) {
        mode = 'pass'
        return
      }
      // A handle inside the pulled area runs its own pull (``useHandlePull``).
      const onHandle = event.target instanceof Element && event.target.closest('[data-sheet-handle]') !== null
      mode = onHandle || scrolledAbove(event.target) ? 'pass' : 'pending'
      startX = touch.clientX
      startY = lastY = touch.clientY
      speed.reset(touch.clientY)
    }

    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (mode === 'pass' || !touch) return
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      if (mode === 'pending') {
        // More sideways than vertical (a strip that scrolls across), or up with
        // no taller detent to reach: the page's.
        if (Math.abs(dx) > Math.abs(dy) || (dy < 0 && !drag.canExpand())) {
          mode = 'pass'
          return
        }
        // A pull at the top has nothing to scroll, so holding the page still
        // from the first move costs nothing and keeps the browser from taking it.
        event.preventDefault()
        if (Math.abs(dy) < PULL_SLOP_PX) return
        mode = 'pull'
        drag.begin()
      }
      event.preventDefault()
      lastY = touch.clientY
      speed.push(touch.clientY)
      drag.move(dy)
    }

    const onEnd = () => {
      if (mode !== 'pull') {
        mode = 'pass'
        return
      }
      mode = 'pass'
      drag.end(lastY - startY, speed.velocity())
    }

    // A cancelled touch is not a decision to close: the sheet springs home.
    const onCancel = () => {
      if (mode === 'pull') drag.cancel()
      mode = 'pass'
    }

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY <= 0 || !drag.canExpand()) return
      event.preventDefault()
      drag.expand()
    }

    body.addEventListener('touchstart', onStart, { passive: true })
    body.addEventListener('touchmove', onMove, { passive: false })
    body.addEventListener('touchend', onEnd)
    body.addEventListener('touchcancel', onCancel)
    body.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      body.removeEventListener('touchstart', onStart)
      body.removeEventListener('touchmove', onMove)
      body.removeEventListener('touchend', onEnd)
      body.removeEventListener('touchcancel', onCancel)
      body.removeEventListener('wheel', onWheel)
    }
  }, [bodyRef, drag, enabled])
}

/**
 * The grab handle's drag, on the same springs as the content's pull (pointer
 * events: the handle is ``touch-action: none``, so the browser never takes
 * the gesture for a scroll). Where the sheet goes for each move is the
 * caller's ``SheetDrag``.
 */
export function useHandlePull(drag: SheetDrag, enabled: boolean) {
  const current = useRef<{ id: number; startY: number; lastY: number; speed: ReturnType<typeof velocityTracker> } | null>(null)
  return {
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      if (!enabled || !event.isPrimary) return
      event.currentTarget.setPointerCapture?.(event.pointerId)
      const speed = velocityTracker()
      speed.reset(event.clientY)
      drag.begin()
      current.current = { id: event.pointerId, startY: event.clientY, lastY: event.clientY, speed }
    },
    onPointerMove(event: React.PointerEvent<HTMLElement>) {
      const now = current.current
      if (!now || now.id !== event.pointerId) return
      now.lastY = event.clientY
      now.speed.push(event.clientY)
      drag.move(event.clientY - now.startY)
    },
    onPointerUp(event: React.PointerEvent<HTMLElement>) {
      const now = current.current
      if (!now || now.id !== event.pointerId) return
      current.current = null
      drag.end(now.lastY - now.startY, now.speed.velocity())
    },
    onPointerCancel(event: React.PointerEvent<HTMLElement>) {
      const now = current.current
      if (!now || now.id !== event.pointerId) return
      current.current = null
      drag.cancel()
    },
  }
}
