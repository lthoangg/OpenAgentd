/**
 * esc esc stops the run (``stop-key-state.ts``). Bound as an app key while a
 * run can be stopped, limited to the chat column, so an open menu or dialog
 * takes the esc first and a terminal in the canvas keeps its own.
 */
import { useEffect, useReducer, type RefObject } from 'react'
import { useShortcut } from '@/lib/keyboard/hooks'
import { STOP_KEY_IDLE, STOP_KEY_WINDOW_MS, pressStops, showsStopHint, stopKeyStep } from './stop-key-state'

export function useStopKey({ canStop, onStop, rootRef }: {
  canStop: boolean
  onStop?: () => void
  /** Inside the chat column; the key works from anywhere in ``#main``. */
  rootRef: RefObject<HTMLElement | null>
}): { hint: boolean; cancel: () => void } {
  const [stopKey, send] = useReducer(stopKeyStep, STOP_KEY_IDLE)
  // The run ended (or Stop went away): disarm in the same render.
  if (!canStop && stopKey.kind === 'armed') send({ type: 'cancel' })

  const armedSeq = stopKey.kind === 'armed' ? stopKey.seq : null
  useEffect(() => {
    if (armedSeq === null) return undefined
    const timer = setTimeout(() => send({ type: 'expire', seq: armedSeq }), STOP_KEY_WINDOW_MS)
    return () => clearTimeout(timer)
  }, [armedSeq])

  useShortcut({ key: 'Escape' }, () => {
    const stops = pressStops(stopKey)
    send({ type: 'press' })
    if (stops) onStop?.()
  }, {
    enabled: canStop && onStop != null,
    within: () => rootRef.current?.closest('#main') ?? rootRef.current,
    // A held Escape repeats keydowns; only fresh presses count toward the
    // two-press window.
    ignoreRepeat: true,
  })

  return { hint: showsStopHint(stopKey), cancel: () => send({ type: 'cancel' }) }
}
