/**
 * useTerminalTouch — every finger on the terminal surface, on touch screens.
 *
 * xterm.js 6 handles no touch at all (xtermjs/xterm.js#5489: a drag does not
 * scroll), so this hook owns the surface's touches. Three gestures:
 *
 * - tap: left alone; xterm focuses its input and the soft keyboard comes
 *   up. ``onTap`` drops a touch selection first.
 * - drag: scroll, with a fling (``terminal-touch-scroll.ts``);
 * - hold: select the word under the finger (``onHold``), then drag to widen
 *   it (``onHoldMove``); near the top or bottom edge the scrollback scrolls
 *   by itself. ``onHoldEnd`` when the finger lifts.
 *
 * A second finger ends the gesture. The gesture is one machine
 * (``terminal-touch-state.ts``) held in a ref, so a finger's moves never
 * re-render the view. The surface needs ``touch-action: none`` so the
 * webview does not scroll or zoom under it.
 */
import { useEffect, useRef, type RefObject } from 'react'

import { LONG_PRESS_MS, swallowReleaseClick } from '@/hooks/use-long-press'
import { mediumHapticFeedback } from '@/lib/haptics'
import { getTerminalRuntime } from '@/stores/useTerminalStore'
import { TOUCH_IDLE, terminalTouchMachine, type TouchGesture, type TouchGestureEvent } from './terminal-touch-state'
import { cellHeight, lineAccumulator, scrollTerminal, startMomentum } from './terminal-touch-scroll'

export interface TerminalTouchHandlers {
  /** A hold came to rest at this client point. */
  onHold: (x: number, y: number) => void
  /** The holding finger moved (or the output scrolled under it). */
  onHoldMove: (x: number, y: number) => void
  onHoldEnd: () => void
  /** A tap: the keyboard comes up as usual. */
  onTap: () => void
}

interface Options extends TerminalTouchHandlers {
  enabled: boolean
  sessionId: string
  surfaceRef: RefObject<HTMLElement | null>
}

/** While selecting, a finger this close (px) to the top or bottom edge scrolls. */
const EDGE_PX = 32
const EDGE_SCROLL_MS = 80

export function useTerminalTouch({ enabled, sessionId, surfaceRef, ...handlers }: Options): void {
  const touchGesture = useRef<TouchGesture>(TOUCH_IDLE)
  const handlersRef = useRef<TerminalTouchHandlers>(handlers)
  useEffect(() => {
    handlersRef.current = handlers
  })

  // A reconnect builds a new xterm: listen to the one on screen.
  const handle = getTerminalRuntime(sessionId)?.handle ?? null
  useEffect(() => {
    const surface = surfaceRef.current
    if (!enabled || !surface) return

    const pointers = new Set<number>()
    let holdTimer: number | null = null
    let edgeTimer: number | null = null
    let stopMomentum: () => void = () => {}
    let last = { x: 0, y: 0 }
    // A hold just ended: its touchend is cancelled (below).
    let holdLifted = false

    const term = () => getTerminalRuntime(sessionId)?.handle?.term
    const lines = lineAccumulator(() => {
      const t = term()
      return t ? cellHeight(t) : 16
    })
    const scroll = (px: number) => {
      const t = term()
      if (t) scrollTerminal(t, lines(px), last)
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
    const stopEdge = () => {
      if (edgeTimer !== null) window.clearTimeout(edgeTimer)
      edgeTimer = null
    }
    // Selecting near an edge: the scrollback moves (1–3 lines a tick, by how
    // deep into the edge the finger is) and the selection follows the finger.
    const edgeScroll = () => {
      edgeTimer = null
      const t = term()
      if (touchGesture.current.kind !== 'selecting' || !t || t.buffer.active.type !== 'normal') return
      const rect = surface.getBoundingClientRect()
      const depth = last.y < rect.top + EDGE_PX ? last.y - (rect.top + EDGE_PX) : last.y > rect.bottom - EDGE_PX ? last.y - (rect.bottom - EDGE_PX) : 0
      if (depth === 0) return
      const step = Math.min(3, 1 + Math.floor(Math.abs(depth) / (EDGE_PX / 2)))
      t.scrollLines(Math.sign(depth) * step)
      handlersRef.current.onHoldMove(last.x, last.y)
      edgeTimer = window.setTimeout(edgeScroll, EDGE_SCROLL_MS)
    }

    const endGesture = () => {
      clearHold()
      stopEdge()
      const [prev] = move({ type: 'cancel' })
      if (prev.kind === 'held' || prev.kind === 'selecting') handlersRef.current.onHoldEnd()
    }

    const onDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') return
      stopMomentum()
      holdLifted = false
      // A finger whose lift never reached the surface (a sheet or the webview
      // took it) must not count as a second finger.
      if (event.isPrimary && pointers.size > 0) {
        pointers.clear()
        endGesture()
      }
      pointers.add(event.pointerId)
      if (pointers.size > 1) {
        endGesture()
        return
      }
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
      if (!pointers.has(event.pointerId) || pointers.size > 1) return
      if (touchGesture.current.kind === 'idle') return
      last = { x: event.clientX, y: event.clientY }
      const [prev, next] = move({ type: 'move', x: event.clientX, y: event.clientY, t: event.timeStamp })
      if (next.kind === 'scrolling') {
        clearHold()
        if (prev.kind === 'scrolling') scroll(next.y - prev.y)
      } else if (next.kind === 'selecting') {
        handlersRef.current.onHoldMove(last.x, last.y)
        if (edgeTimer === null) edgeTimer = window.setTimeout(edgeScroll, EDGE_SCROLL_MS)
      }
    }

    const onEnd = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return
      if (pointers.size > 0) return
      clearHold()
      stopEdge()
      const cancelled = event.type === 'pointercancel'
      const [prev] = move(cancelled ? { type: 'cancel' } : { type: 'up' })
      if (prev.kind === 'held' || prev.kind === 'selecting') {
        // The hold was ours even when the browser took it for its own long
        // press and cancelled the pointer (Chromium does). The release must
        // not also click: that would focus xterm and bring the keyboard up.
        swallowReleaseClick()
        holdLifted = !cancelled
        handlersRef.current.onHoldEnd()
      } else if (cancelled) {
        return
      } else if (prev.kind === 'pressed') {
        handlersRef.current.onTap()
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
      if (!holdLifted) return
      holdLifted = false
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
      stopEdge()
      stopMomentum()
      if (touchGesture.current.kind !== 'idle') move({ type: 'cancel' })
    }
  }, [enabled, handle, sessionId, surfaceRef])
}
