/**
 * TerminalTouchSelection — what a touch selection shows over the terminal:
 * two handles at its ends and a bar of actions above it (Copy, Paste, Add
 * to chat, ⋯), as text selection works in any phone app. A hold on a blank
 * cell shows the bar alone (Paste, Select all, ⋯).
 *
 * The selection itself is xterm's (``use-terminal-touch-selection.ts``);
 * this only places the handles and the bar over its cells, again whenever
 * the output scrolls or redraws. A handle is a 44px target around a small
 * knob; dragging one moves that end, and the bar hides until it lifts.
 */
import { useEffect, useReducer, type CSSProperties } from 'react'
import { Ellipsis } from 'lucide-react'

import { getTerminalRuntime } from '@/stores/useTerminalStore'
import { touchBarItems, type TerminalMenuAction } from './terminal-menu'
import type { TouchSelection, TouchSelectionEvent } from './terminal-selection-state'
import { cellAt, cellGrid, cellPoint, rowOnScreen, type Cell, type CellGrid } from './terminal-touch-select'

interface TerminalTouchSelectionProps {
  sessionId: string
  selection: TouchSelection
  send: (event: TouchSelectionEvent) => void
  onAction: (action: TerminalMenuAction) => void
  onMore: () => void
}

/** The bar's height and its gap to the selection, in px. */
const BAR_HEIGHT = 40
const BAR_GAP = 12
/** A handle's touch target, centred on its knob. */
const HANDLE_TARGET = 44

export function TerminalTouchSelection({ sessionId, selection: touchSelection, send, onAction, onMore }: TerminalTouchSelectionProps) {
  // It measures the screen while it renders, again on every redraw tick:
  // memoized, those reads would keep the first frame's positions.
  'use no memo'
  // Redraw over the cells whenever xterm scrolls or renders.
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const active = touchSelection.kind !== 'none'
  const handle = getTerminalRuntime(sessionId)?.handle ?? null
  useEffect(() => {
    const term = handle?.term
    if (!active || !term) return
    const subscriptions = [term.onScroll?.(redraw), term.onRender?.(redraw)]
    return () => subscriptions.forEach((subscription) => subscription?.dispose())
  }, [active, handle])

  const term = handle?.term
  // The positioned box this overlay is drawn in (``TerminalView``).
  const frame = term?.element?.closest<HTMLElement>('[data-terminal-frame]')
  if (!active || !term || !frame) return null
  const grid = cellGrid(term)
  const origin = frame.getBoundingClientRect()
  const local = (point: { x: number; y: number }) => ({ x: point.x - origin.left, y: point.y - origin.top })

  let barTop: number
  let start: { x: number; y: number } | null = null
  let end: { x: number; y: number } | null = null
  if (touchSelection.kind === 'selected') {
    const { range } = touchSelection
    if (rowOnScreen(grid, range.start.row)) start = local(cellPoint(grid, range.start))
    if (rowOnScreen(grid, range.end.row)) {
      const corner = local(cellPoint(grid, range.end))
      end = { x: corner.x + grid.cellWidth, y: corner.y + grid.cellHeight }
    }
    // Above the first line, or under the last when there is no room above.
    const above = (start?.y ?? 0) - BAR_GAP - BAR_HEIGHT
    barTop = above >= 0 ? above : (end?.y ?? BAR_GAP) + BAR_GAP
  } else {
    const at = local(touchSelection.at)
    barTop = at.y - BAR_GAP - BAR_HEIGHT >= 0 ? at.y - BAR_GAP - BAR_HEIGHT : at.y + BAR_GAP + grid.cellHeight
  }
  barTop = Math.max(4, Math.min(origin.height - BAR_HEIGHT - 4, barTop))
  const showBar = touchSelection.kind === 'caret' || !touchSelection.moving

  return (
    <>
      {start && <SelectionHandle end="start" at={start} grid={grid} send={send} />}
      {end && <SelectionHandle end="end" at={end} grid={grid} send={send} />}
      {showBar && (
        <div
          role="toolbar"
          aria-label="Selection"
          className="absolute left-1/2 z-20 flex -translate-x-1/2 overflow-hidden rounded-menu border border-(--color-border-subtle) bg-(--bg-card) text-sm text-(--color-text) shadow-(--shadow-depth)"
          style={{ top: barTop, height: BAR_HEIGHT }}
          data-swipe-ignore
        >
          {touchBarItems(touchSelection.kind === 'selected').map((item) => (
            <BarButton key={item.action} onPress={() => onAction(item.action)}>{item.label}</BarButton>
          ))}
          <BarButton label="More actions" onPress={onMore}>
            <Ellipsis className="size-4" aria-hidden="true" />
          </BarButton>
        </div>
      )}
    </>
  )
}

function BarButton({ label, onPress, children }: { label?: string; onPress: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      className="flex h-full items-center whitespace-nowrap border-l border-(--color-border-subtle) px-3.5 select-none first:border-l-0 active:bg-(--bg-key)"
      // A press must not move the focus: that would bring the keyboard up.
      onPointerDown={(event) => event.preventDefault()}
      onClick={onPress}
    >
      {children}
    </button>
  )
}

interface SelectionHandleProps {
  end: 'start' | 'end'
  /** The selection's corner in frame px: top-left of the first cell, bottom-right of the last. */
  at: { x: number; y: number }
  grid: CellGrid
  send: (event: TouchSelectionEvent) => void
}

/** One end of the selection: a stem the height of a row, a knob above the start or below the end. */
function SelectionHandle({ end, at, grid, send }: SelectionHandleProps) {
  const stemTop = end === 'start' ? at.y : at.y - grid.cellHeight
  const knobY = end === 'start' ? at.y - 6 : at.y + 6
  // The finger sits on the knob, off the row: aim at the row it marks.
  const aim = end === 'start' ? grid.cellHeight * 0.6 : -grid.cellHeight * 0.6
  const cellUnder = (event: React.PointerEvent): Cell => cellAt(grid, event.clientX, event.clientY + aim)
  const target: CSSProperties = { left: at.x - HANDLE_TARGET / 2, top: knobY - HANDLE_TARGET / 2, width: HANDLE_TARGET, height: HANDLE_TARGET }
  return (
    <>
      <span aria-hidden="true" className="pointer-events-none absolute z-20 w-0.5 bg-(--color-text)" style={{ left: at.x - 1, top: stemTop, height: grid.cellHeight }} />
      <span
        aria-hidden="true"
        data-testid={`selection-handle-${end}`}
        className="absolute z-20 flex touch-none items-center justify-center"
        style={target}
        onPointerDown={(event) => {
          event.preventDefault()
          event.stopPropagation()
          event.currentTarget.setPointerCapture?.(event.pointerId)
          send({ type: 'grab', end })
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture?.(event.pointerId) === false) return
          send({ type: 'drag', cell: cellUnder(event) })
        }}
        onPointerUp={() => send({ type: 'release' })}
        onPointerCancel={() => send({ type: 'release' })}
      >
        <span className="size-3 rounded-full bg-(--color-text)" />
      </span>
    </>
  )
}
