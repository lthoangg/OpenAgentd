/**
 * A long list inside a turn (a run of steps, an opened fold) that draws only
 * the rows near the screen, with the transcript's own window
 * (``useTranscriptWindow``). Inside ``TranscriptWindowContext`` and past
 * ``LIST_WINDOW_FROM`` rows; otherwise every row is drawn. The structure is
 * the same either way (one container, one element per row), so crossing the
 * size keeps every row's component and state.
 */
import { createContext, useContext, useRef, type ReactNode, type RefObject } from 'react'
import { useTranscriptWindow } from './useTranscriptWindow'

export interface TranscriptWindowContextValue {
  scrollRef: RefObject<HTMLElement | null>
  isFollowing: () => boolean
  isHeld: () => boolean
  holdPlace?: () => boolean
  keepEnd?: () => void
  /** ``reader`` or ``detailed``: measured heights belong to one. */
  layoutKey: string
}

/** Set by ``AgentView`` around its turns. */
export const TranscriptWindowContext = createContext<TranscriptWindowContextValue | null>(null)

/** Rows from which a list inside a turn draws only those near the screen. */
export const LIST_WINDOW_FROM = 60

const NO_SCROLLER: RefObject<HTMLElement | null> = { current: null }
const never = () => false

export function WindowedList({ keys, cacheKey, className, renderRow }: {
  /** Row keys, in order; stable across renders. */
  keys: readonly string[]
  /** Names the list across leaving and coming back to the page. */
  cacheKey: string
  className?: string
  renderRow: (index: number) => ReactNode
}) {
  const context = useContext(TranscriptWindowContext)
  const containerRef = useRef<HTMLDivElement>(null)
  const win = useTranscriptWindow({
    scrollRef: context?.scrollRef ?? NO_SCROLLER,
    containerRef,
    keys,
    layoutKey: context?.layoutKey ?? '',
    isFollowing: context?.isFollowing ?? never,
    isHeld: context?.isHeld ?? never,
    holdPlace: context?.holdPlace,
    keepEnd: context?.keepEnd,
    cacheKey: `${context?.layoutKey ?? ''}:${cacheKey}`,
    enabled: context !== null && keys.length >= LIST_WINDOW_FROM,
  })
  const rows: ReactNode[] = []
  for (let i = win.first; i < win.last; i++) {
    rows.push(<div key={keys[i]} data-window-row={keys[i]}>{renderRow(i)}</div>)
  }
  return (
    <div ref={containerRef} className={className}>
      {win.before > 0 && <div aria-hidden="true" data-window-spacer="before" style={{ height: win.before }} />}
      {rows}
      {win.after > 0 && <div aria-hidden="true" data-window-spacer="after" style={{ height: win.after }} />}
    </div>
  )
}
