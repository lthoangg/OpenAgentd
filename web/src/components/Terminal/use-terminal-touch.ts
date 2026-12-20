/**
 * useTerminalTouch — every finger on the terminal surface, on touch screens.
 *
 * xterm.js 6 handles no touch at all (xtermjs/xterm.js#5489: a drag does not
 * scroll), so this hook owns the surface's touches. Four gestures:
 *
 * - tap: left alone; xterm focuses its input and the soft keyboard comes
 *   up. A tap that only drops a touch selection (``onTap`` answers true)
 *   stops there: its release is swallowed, so the keyboard stays as it was.
 * - drag: scroll, with a fling (``terminal-touch-scroll.ts``);
 * - hold and lift: select the word under the finger (``onHold``, then
 *   ``onHoldEnd``); its handles widen it;
 * - hold then drag: steer the cursor. The drag drops the word
 *   (``onSteerStart``) and its travel goes to the shell as arrow keys
 *   (``terminal-touch-steer.ts``), each with a tick; ``onSteer`` names the
 *   last direction for the pad on screen, ``null`` when the finger lifts.
 *
 * - pinch: two fingers set the terminal's text size (``onPinchStart``, then
 *   ``onPinch`` with the scale since the fingers went down, ``onPinchEnd``).
 *
 * A second finger ends a one-finger gesture and starts the pinch. The gesture is one machine
 * (``terminal-touch-state.ts``) held in a ref, so a finger's moves never
 * re-render the view. The surface needs ``touch-action: none`` so the
 * webview does not scroll or zoom under it.
 */
import { useEffect, useRef, type RefObject } from 'react'

import { LONG_PRESS_MS, swallowReleaseClick } from '@/hooks/use-long-press'
import { haptic, mediumHapticFeedback } from '@/lib/haptics'
import { getTerminalRuntime, useTerminalStore } from '@/stores/useTerminalStore'
import { TOUCH_IDLE, terminalTouchMachine, type TouchGesture, type TouchGestureEvent } from './terminal-touch-state'
import { cellHeight, lineAccumulator, scrollTerminal, startMomentum } from './terminal-touch-scroll'
import { cellGrid } from './terminal-touch-select'
import { arrowKey, steerDirection, steerSteps, type SteerDirection } from './terminal-touch-steer'

export interface TerminalTouchHandlers {
  /** A hold came to rest at this client point. */
  onHold: (x: number, y: number) => void
  /** The held finger started to drag: it steers now, and selects nothing. */
  onSteerStart: () => void
  onHoldEnd: () => void
  /** A tap. True when it dropped a selection, and should do nothing else. */
  onTap: () => boolean
}

interface Options extends TerminalTouchHandlers {
  enabled: boolean
  sessionId: string
  surfaceRef: RefObject<HTMLElement | null>
  /** The direction a steering finger last sent, ``null`` when it lifts. */
  onSteer: (direction: SteerDirection | null) => void
  onPinchStart: () => void
  /** Two fingers' distance over their distance when the second came down. */
  onPinch: (scale: number) => void
  onPinchEnd: () => void
}

export function useTerminalTouch({ enabled, sessionId, surfaceRef, ...handlers }: Options): void {
  const touchGesture = useRef<TouchGesture>(TOUCH_IDLE)
  const handlersRef = useRef<Omit<Options, 'enabled' | 'sessionId' | 'surfaceRef'>>(handlers)
  useEffect(() => {
    handlersRef.current = handlers
  })

  // A reconnect builds a new xterm: listen to the one on screen.
  const handle = getTerminalRuntime(sessionId)?.handle ?? null
  useEffect(() => {
    const surface = surfaceRef.current
    if (!enabled || !surface) return

    // Each finger down on the surface, where it is now.
    const pointers = new Map<number, { x: number; y: number }>()
    // Two fingers' distance when the pinch began.
    let pinchFrom: number | null = null
    const spread = () => {
      const [a, b] = [...pointers.values()]
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
    }
    let holdTimer: number | null = null
    let stopMomentum: () => void = () => {}
    let last = { x: 0, y: 0 }
    // A hold, or a tap that dropped a selection, just lifted: its touchend
    // is cancelled (below), so no click reaches xterm.
    let stopTouchEnd = false
    // Steps the steering finger has sent so far, signed along its axis.
    let steered = 0

    const term = () => getTerminalRuntime(sessionId)?.handle?.term
    const lines = lineAccumulator(() => {
      const t = term()
      return t ? cellHeight(t) : 16
    })
    const scroll = (px: number) => {
      const t = term()
      if (t) scrollTerminal(t, lines(px), last)
    }
    // Send the arrows the finger's travel owes since the last move, one key
    // per call so an armed Ctrl or Alt applies to the first one only.
    const steer = (gesture: Extract<TouchGesture, { kind: 'steering' }>) => {
      const t = term()
      if (!t) return
      const grid = cellGrid(t)
      const steps = steerSteps(gesture.axis, last.x - gesture.x0, last.y - gesture.y0, { width: grid.cellWidth, height: grid.cellHeight })
      const owed = steps - steered
      if (owed === 0) return
      steered = steps
      const direction = steerDirection(gesture.axis, owed)
      const key = arrowKey(direction, t.modes.applicationCursorKeysMode)
      for (let i = 0; i < Math.abs(owed); i++) useTerminalStore.getState().sendInput(sessionId, key)
      haptic('tick')
      handlersRef.current.onSteer(direction)
    }

    const move = (event: TouchGestureEvent): [TouchGesture, TouchGesture] => {
      const prev = touchGesture.current
      touchGesture.current = terminalTouchMachine.transition(prev, event)
      return [prev, touchGesture.current]
    }

    const clearHold = () => {
      if (holdTimer !== null) window.clearTimeout(holdTimer)
      holdTimer = null
    }

    const endGesture = () => {
      clearHold()
      const [prev] = move({ type: 'cancel' })
      if (prev.kind === 'held') handlersRef.current.onHoldEnd()
      if (prev.kind === 'steering') handlersRef.current.onSteer(null)
    }

    const onDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') return
      stopMomentum()
      stopTouchEnd = false
      // A finger whose lift never reached the surface (a sheet or the webview
      // took it) must not count as a second finger.
      if (event.isPrimary && pointers.size > 0) {
        pointers.clear()
        endGesture()
        if (pinchFrom !== null) {
          pinchFrom = null
          handlersRef.current.onPinchEnd()
        }
      }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pointers.size === 2) {
        endGesture()
        pinchFrom = spread()
        handlersRef.current.onPinchStart()
      }
      if (pointers.size > 1) return
      last = { x: event.clientX, y: event.clientY }
      move({ type: 'down', x: event.clientX, y: event.clientY, t: event.timeStamp })
      clearHold()
      holdTimer = window.setTimeout(() => {
        holdTimer = null
        const [, next] = move({ type: 'hold' })
        if (next.kind !== 'held') return
        mediumHapticFeedback()
        handlersRef.current.onHold(last.x, last.y)
      }, LONG_PRESS_MS)
    }

    const onMove = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) return
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pinchFrom !== null) {
        if (pointers.size === 2 && pinchFrom > 0) handlersRef.current.onPinch(spread() / pinchFrom)
        return
      }
      if (pointers.size > 1) return
      if (touchGesture.current.kind === 'idle') return
      last = { x: event.clientX, y: event.clientY }
      const [prev, next] = move({ type: 'move', x: event.clientX, y: event.clientY, t: event.timeStamp })
      if (next.kind === 'scrolling') {
        clearHold()
        if (prev.kind === 'scrolling') scroll(next.y - prev.y)
      } else if (next.kind === 'steering') {
        if (prev.kind === 'held') {
          steered = 0
          handlersRef.current.onSteerStart()
        }
        steer(next)
      }
    }

    const onEnd = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return
      // The pinch ends with its first lift; the other finger then does nothing.
      if (pinchFrom !== null) {
        pinchFrom = null
        handlersRef.current.onPinchEnd()
        return
      }
      if (pointers.size > 0) return
      clearHold()
      const cancelled = event.type === 'pointercancel'
      const [prev] = move(cancelled ? { type: 'cancel' } : { type: 'up' })
      if (prev.kind === 'held' || prev.kind === 'steering') {
        // The hold was ours even when the browser took it for its own long
        // press and cancelled the pointer (Chromium does). The release must
        // not also click: that would focus xterm and bring the keyboard up.
        swallowReleaseClick()
        stopTouchEnd = !cancelled
        if (prev.kind === 'held') handlersRef.current.onHoldEnd()
        else handlersRef.current.onSteer(null)
      } else if (cancelled) {
        return
      } else if (prev.kind === 'pressed') {
        if (handlersRef.current.onTap()) {
          swallowReleaseClick()
          stopTouchEnd = true
        }
      } else if (prev.kind === 'scrolling') {
        stopMomentum = startMomentum(prev.velocity, scroll)
      }
    }

    // Typing ends a fling: the keys scroll xterm to the prompt, and a fling
    // still running would carry the screen away from it again.
    const typed = handle?.term.onData(() => stopMomentum())

    // A browser turns a lifted finger into mouse events (Chromium does after
    // a hold): xterm would take that mousedown as a click, drop the selection
    // the hold made and bring the keyboard up. Cancelling the touchend stops
    // them; the click is swallowed too (swallowReleaseClick).
    const onTouchEnd = (event: TouchEvent) => {
      if (!stopTouchEnd) return
      stopTouchEnd = false
      if (event.cancelable) event.preventDefault()
    }

    surface.addEventListener('pointerdown', onDown)
    surface.addEventListener('touchend', onTouchEnd, { passive: false })
    surface.addEventListener('pointermove', onMove)
    surface.addEventListener('pointerup', onEnd)
    surface.addEventListener('pointercancel', onEnd)
    return () => {
      surface.removeEventListener('pointerdown', onDown)
      surface.removeEventListener('pointermove', onMove)
      surface.removeEventListener('pointerup', onEnd)
      surface.removeEventListener('pointercancel', onEnd)
      surface.removeEventListener('touchend', onTouchEnd)
      typed?.dispose()
      clearHold()
      stopMomentum()
      if (touchGesture.current.kind !== 'idle') move({ type: 'cancel' })
    }
  }, [enabled, handle, sessionId, surfaceRef])
}
