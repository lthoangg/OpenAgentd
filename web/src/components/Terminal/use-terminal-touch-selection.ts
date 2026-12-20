/**
 * useTerminalTouchSelection — the touch selection of one terminal: the
 * machine (``terminal-selection-state.ts``), the gesture handlers that feed
 * it (``use-terminal-touch.ts`` calls them), and the effect that draws its
 * range as xterm's own selection, so Copy and Add to chat read it like a
 * mouse selection. When xterm drops the selection itself (new output
 * trimmed it, Clear), the machine follows.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'

import { getTerminalRuntime } from '@/stores/useTerminalStore'
import { NO_TOUCH_SELECTION, touchSelectionStep, type TouchSelection, type TouchSelectionEvent } from './terminal-selection-state'
import { cellAt, cellGrid, selectArgs, wordAt, type CellRange } from './terminal-touch-select'
import type { TerminalTouchHandlers } from './use-terminal-touch'

export interface TerminalTouchSelectionApi {
  touchSelection: TouchSelection
  send: (event: TouchSelectionEvent) => void
  handlers: TerminalTouchHandlers
  /** Select the whole buffer. */
  selectAll: () => void
}

export function useTerminalTouchSelection(sessionId: string): TerminalTouchSelectionApi {
  const [touchSelection, send] = useReducer(touchSelectionStep, NO_TOUCH_SELECTION)
  const term = useCallback(() => getTerminalRuntime(sessionId)?.handle?.term, [sessionId])

  // Draw the range as xterm's selection; drop it when the touch selection ends.
  const drew = useRef(false)
  useEffect(() => {
    const t = term()
    if (!t) return
    if (touchSelection.kind === 'selected') {
      t.select(...selectArgs(touchSelection.range, t.cols))
      drew.current = true
    } else if (drew.current) {
      drew.current = false
      t.clearSelection()
    }
  }, [touchSelection, term])

  // xterm dropped the selection (Clear, a trimmed scrollback): follow it.
  // ``shownRef``: a selection or a hold's bar is on screen, which a tap drops.
  const selectedRef = useRef(false)
  const shownRef = useRef(false)
  useEffect(() => {
    selectedRef.current = touchSelection.kind === 'selected'
    shownRef.current = touchSelection.kind !== 'none'
  }, [touchSelection])
  const handleReady = getTerminalRuntime(sessionId)?.handle ?? null
  useEffect(() => {
    const t = handleReady?.term
    if (!t) return
    const subscription = t.onSelectionChange(() => {
      if (selectedRef.current && !t.hasSelection()) {
        drew.current = false
        send({ type: 'clear' })
      }
    })
    return () => subscription.dispose()
  }, [handleReady])

  const handlers = useMemo<TerminalTouchHandlers>(() => ({
    onHold: (x, y) => {
      const t = term()
      if (!t) return
      const cell = cellAt(cellGrid(t), x, y)
      const line = t.buffer.active.getLine(cell.row)
      const word = line ? wordAt(line, cell.col, t.cols, t.options.wordSeparator) : null
      const range: CellRange | null = word ? { start: { col: word.start, row: cell.row }, end: { col: word.end, row: cell.row } } : null
      send({ type: 'hold', word: range, at: { x, y } })
    },
    // The held finger steers the cursor instead: the word it selected goes.
    onSteerStart: () => send({ type: 'clear' }),
    onHoldEnd: () => send({ type: 'release' }),
    onTap: () => {
      const shown = shownRef.current
      send({ type: 'clear' })
      return shown
    },
  }), [term])

  const selectAll = useCallback(() => {
    const t = term()
    if (!t) return
    const last = Math.max(0, t.buffer.active.length - 1)
    send({ type: 'all', range: { start: { col: 0, row: 0 }, end: { col: t.cols - 1, row: last } } })
  }, [term])

  return { touchSelection, send, handlers, selectAll }
}
