/**
 * PhoneStack — the phone's navigation stack, two levels deep: a root screen
 * (Sessions) with one page pushed over it (a chat), as UINavigationController
 * draws it.
 *
 * Both layers stay mounted, so popping back to Sessions keeps its scroll and
 * pushing a chat does not remount the transcript. ``pushed`` comes from the
 * route; the stack only animates toward it. A push slides the page in from
 * the right while the root drifts a third of the way left under a dimming
 * scrim (iOS's parallax); a pop reverses it.
 *
 * Back is by level, not by history: the ‹ button, a swipe from the left edge
 * and Android Back all call ``onBack``, which routes to the parent. The edge
 * swipe (``useEdgeBack``, shared with the canvas page) follows the finger exactly (``SpringValue`` writes ``translate``
 * straight to the DOM, so the transcript never re-renders per frame) and on
 * release springs on with the finger's speed: past a third of the width or a
 * flick pops, otherwise the page springs back.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type TouchEvent } from 'react'

import { useReducedMotion } from '@/hooks/useReducedMotion'
import { useBackHandler } from '@/lib/back/back-button'
import { SpringValue } from '@/lib/drawer-motion'
import { haptic, outcomeHapticFeedback } from '@/lib/haptics'
export { EDGE_ZONE } from './useEdgeBack'
import { EDGE_ZONE, dragCommits, startDrag, touchOwnedBy, trackDrag, useEdgeBack, type EdgeDrag } from './useEdgeBack'

/** How far (fraction of the width) the root drifts left under a pushed page. */
const PARALLAX = 0.3
/** Scrim strength over the root at full push. */
const SCRIM = 0.12
/** How far (fraction of the finger's travel) a blocked forward swipe gives. */
const RUBBER_BAND = 0.12

export interface PhoneStackProps {
  root: ReactNode
  page: ReactNode
  /** A page is pushed over the root (the route says so). */
  pushed: boolean
  /** Route to the parent: the ‹ button, the edge swipe and Android Back. */
  onBack: () => void
  /** Edge swipe and Android Back may pop; off while a sheet or overlay is up. */
  backEnabled?: boolean
  /**
   * Swiping left from the root's right edge pushes the page (Servers →
   * Sessions). Off when
   * absent. ``forwardBlocked`` makes the swipe rubber-band back with an
   * error tick instead (no server to open).
   */
  onForward?: () => void
  forwardBlocked?: boolean
}

export function PhoneStack({ root, page, pushed, onBack, backEnabled = true, onForward, forwardBlocked = false }: PhoneStackProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion() === true
  // Which layer is at rest on top, for ``inert`` and hiding the covered
  // page. Only the two ends set state; frames in between write the DOM.
  const [settled, setSettled] = useState<0 | 1>(pushed ? 1 : 0)
  const settledRef = useRef(settled)
  const forwardDrag = useRef<EdgeDrag | null>(null)
  // A forward swipe is pulling the page in: show it before it settles.
  const [peeking, setPeeking] = useState(false)

  // Created once; ``pushed`` only seeds where it starts.
  const [spring] = useState(
    () =>
      new SpringValue(
        (progress) => {
          const pageEl = pageRef.current
          const rootEl = rootRef.current
          if (pageEl) pageEl.style.translate = progress >= 1 ? '' : `${(1 - progress) * 100}% 0`
          if (rootEl) rootEl.style.translate = progress <= 0 ? '' : `${-PARALLAX * progress * 100}% 0`
          if (scrimRef.current) scrimRef.current.style.opacity = String(progress * SCRIM)
          const end = progress >= 1 ? 1 : progress <= 0 ? 0 : null
          if (end !== null && end !== settledRef.current) {
            settledRef.current = end
            setSettled(end)
          }
        },
        { initial: pushed ? 1 : 0, min: 0, max: 1 },
      ),
  )

  useLayoutEffect(() => {
    spring.set(spring.value)
    return () => spring.cancel()
  }, [spring])

  useEffect(() => {
    spring.reduced = reduced
  }, [spring, reduced])

  const { handlers: backHandlers, dragRef: backDrag } = useEdgeBack({ enabled: pushed && backEnabled, driver: spring, onBack })

  // The route moved: animate to it, unless the finger is still on the page.
  useEffect(() => {
    if (backDrag.current?.axis === 'x') return
    spring.settle(pushed ? 1 : 0)
  }, [spring, pushed, backDrag])

  useBackHandler(pushed && backEnabled, onBack, { gesture: spring })

  // One soft tap for a push, whether a tap or a swipe made it.
  const wasPushed = useRef(pushed)
  useEffect(() => {
    if (pushed && !wasPushed.current) haptic('tick')
    wasPushed.current = pushed
  }, [pushed])

  // Forward: a leftward swipe from the right edge of the root pulls the page in.
  const onRootTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    forwardDrag.current = null
    if (pushed || !onForward || event.touches.length !== 1) return
    const touch = event.touches[0]
    const rect = event.currentTarget.getBoundingClientRect()
    const width = rect.width || window.innerWidth
    if ((rect.right || width) - touch.clientX > EDGE_ZONE || !touchOwnedBy(event.currentTarget, event.target)) return
    forwardDrag.current = startDrag(touch.clientX, touch.clientY, width, event.timeStamp)
  }

  const onRootTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const state = forwardDrag.current
    if (!state) return
    const touch = event.touches[0]
    const wasPending = state.axis === 'pending'
    if (!trackDrag(state, touch.clientX, state.startX - touch.clientX, touch.clientY - state.startY, event.timeStamp, -1)) return
    if (wasPending) setPeeking(true)
    spring.set((forwardBlocked ? state.dx * RUBBER_BAND : state.dx) / state.width)
  }

  const onRootTouchEnd = () => {
    const state = forwardDrag.current
    forwardDrag.current = null
    if (!state || state.axis !== 'x') return
    setPeeking(false)
    const velocity = (state.velocity * 1000) / state.width
    const commit = dragCommits(state)
    if (forwardBlocked) {
      if (commit) void outcomeHapticFeedback('error')
      spring.settle(0)
      return
    }
    if (commit) {
      spring.settle(1, velocity)
      onForward?.()
    } else {
      spring.settle(0, velocity)
    }
  }

  const atRoot = settled === 0 && !pushed && !peeking
  return (
    <div data-phone-stack="" className="relative h-full w-full overflow-hidden">
      <div ref={rootRef} data-phone-stack-root="" inert={pushed && settled === 1} aria-hidden={pushed && settled === 1 ? true : undefined}
        className="absolute inset-0"
        onTouchStart={onRootTouchStart}
        onTouchMove={onRootTouchMove}
        onTouchEnd={onRootTouchEnd}
        onTouchCancel={onRootTouchEnd}
      >
        {root}
        <div ref={scrimRef} aria-hidden="true" className="pointer-events-none absolute inset-0 bg-(--color-overlay) opacity-0" />
      </div>
      <div
        ref={pageRef}
        data-phone-stack-page=""
        inert={!pushed}
        aria-hidden={!pushed ? true : undefined}
        className={atRoot ? 'invisible absolute inset-0' : 'absolute inset-0 bg-(--bg-page) shadow-(--shadow-depth)'}
        {...backHandlers}
      >
        {page}
      </div>
    </div>
  )
}
