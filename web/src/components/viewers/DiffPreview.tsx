/**
 * Unified diff body with a line-number gutter. ``autoScroll`` centres the
 * first change in the nearest scroll container on mount — right for a
 * single-file view, wrong for inline peeks in a list (each would move the
 * list), so those pass ``autoScroll={false}``.
 *
 * ``layout="split"`` lays the old file beside the new one instead: each row
 * pairs a removed line with the added line that took its place (a blank half
 * when a side has none) and context sits on both sides. Split rows always
 * wrap, in their half.
 *
 * A long diff draws only the rows near view (``LineWindow``). ``findable``
 * (a diff that fills a view, not a peek) adds Find in diff on ⌘F / Ctrl+F
 * while its scroll container has focus.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { DIFF_LINE_INSET, DiffMark } from './DiffMark'
import { diffRows } from './diff-rows'
import type { DiffRow } from './diff-rows'
import { LineWindow, scrollParent } from './LineWindow'
import type { LineWindowHandle } from './LineWindow'
import { findShortcut, ViewerFind } from './ViewerFind'

/** 11px text at leading-relaxed plus the row's 4px padding. */
const ROW_HEIGHT_PX = 22

const SEPARATOR_CLASS = 'flex min-w-0 items-center select-none border-y border-(--color-border)/20 bg-(--bg-page)'
const SEPARATOR_TEXT_CLASS = 'min-w-0 px-3 py-0.5 text-xs md:text-meta text-(--color-text-subtle) [overflow-wrap:anywhere]'

export function DiffPreview({ diff, autoScroll = true, wrap = true, layout = 'unified', findable = false, findRequest = 0 }: {
  diff: string
  autoScroll?: boolean
  /**
   * Wrap long lines (the default). Off, each line keeps its width and the
   * diff scrolls sideways as one block (a phone's default; mockup J7).
   */
  wrap?: boolean
  layout?: 'unified' | 'split'
  findable?: boolean
  /** Bumped to open Find in diff (a toolbar button). */
  findRequest?: number
}) {
  const split = layout === 'split'
  const { rows, firstChange, widest, numberDigits } = useMemo(() => diffRows(diff, split), [diff, split])
  // At least the 4-digit width; wider for a file past line 9,999.
  const gutter = `max(2.25rem, calc(${numberDigits}ch + 0.5rem))`
  const windowRef = useRef<LineWindowHandle>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  useEffect(() => {
    if (findRequest > 0) setFindOpen(true)
  }, [findRequest])
  const findRoot = useCallback(() => rootRef.current, [])
  const findTexts = useMemo(() => rows.map(rowText), [rows])

  useEffect(() => {
    if (autoScroll && firstChange >= 0) windowRef.current?.reveal(firstChange)
  }, [diff, autoScroll, firstChange])

  // The scroll container is the caller's, so ⌘F is heard there.
  useEffect(() => {
    const scroller = findable ? scrollParent(rootRef.current) : null
    if (!scroller) return
    const onKey = findShortcut(() => setFindOpen(true))
    scroller.addEventListener('keydown', onKey)
    return () => scroller.removeEventListener('keydown', onKey)
  }, [findable])

  const sideways = !wrap && !split
  const renderRow = (index: number, measure: ((el: Element | null) => void) | undefined) => (
    <DiffRowView key={index} index={index} row={rows[index]} wrap={wrap} measure={measure} gutter={gutter} />
  )
  // Rows wrap, so nothing scrolls sideways and the gutter needs no
  // ``sticky``: a sticky cell on every row made scrolling ~6x costlier.
  return (
    <>
      {findOpen && (
        // Pinned to the top of the scroll container, over the rows.
        <div className="sticky top-0 z-20 h-0">
          <ViewerFind
            label="Find in diff"
            texts={findTexts}
            root={findRoot}
            onReveal={(row) => windowRef.current?.reveal(row)}
            onClose={() => {
              setFindOpen(false)
              scrollParent(rootRef.current)?.focus()
            }}
            className="absolute right-3 top-2"
          />
        </div>
      )}
      {/* Sideways only: ``overflow-x: auto`` alone computes ``overflow-y`` to
          ``auto`` too, and the window would take this content-tall box for
          its vertical scroller and draw every row. */}
      <div ref={rootRef} data-diff-wrap={wrap || split ? 'on' : 'off'} data-diff-layout={layout} className={cn('bg-(--bg-card) font-mono text-meta leading-relaxed', sideways && 'overflow-x-auto overflow-y-hidden touch-pan-x')}>
        <LineWindow
        count={rows.length}
        estimateSize={ROW_HEIGHT_PX}
        renderRow={renderRow}
        handle={windowRef}
        className={sideways ? 'w-max min-w-full' : 'min-w-0'}
        // Only the drawn rows set the width, so an unwrapped diff reserves
        // its longest line's width up front: it does not change as it scrolls.
        style={sideways ? { minWidth: `calc(${widest}ch + ${DIFF_LINE_INSET} + ${gutter})` } : undefined}
        />
      </div>
    </>
  )
}

/** What Find searches in a row, in the order its text appears on screen. */
function rowText(row: DiffRow): string {
  if (row.type === 'line' || row.type === 'context') return row.line.text
  if (row.type === 'pair') return `${row.left?.text ?? ''}\n${row.right?.text ?? ''}`
  return ''
}

function DiffRowView({ index, row, wrap, measure, gutter }: {
  index: number
  row: DiffRow
  wrap: boolean
  measure: ((el: Element | null) => void) | undefined
  /** The line-number column's CSS width. */
  gutter: string
}) {
  if (row.type === 'note' || row.type === 'hunk') {
    return (
      <div data-index={index} ref={measure} data-find-skip="" className={SEPARATOR_CLASS}>
        <div className="shrink-0 border-r border-(--color-border)/40 bg-inherit">
          <span className="block py-0.5" style={{ width: gutter }} />
        </div>
        <span className={SEPARATOR_TEXT_CLASS}>
          {row.type === 'note' ? row.text : `${row.skipped} line${row.skipped === 1 ? '' : 's'} unchanged`}
        </span>
      </div>
    )
  }
  if (row.type === 'pair' || row.type === 'context') {
    const left = row.type === 'pair' ? row.left : row.line
    const right = row.type === 'pair' ? row.right : row.line
    const kind = (side: 'del' | 'add') => (row.type === 'context' ? 'ctx' : (side === 'del' ? left : right) ? side : 'empty')
    return (
      <div data-index={index} ref={measure} data-split-row="" className="grid min-w-0 grid-cols-2 items-stretch">
        <SplitHalf kind={kind('del')} lineNo={left?.oldNo} text={left?.text} gutter={gutter} />
        <SplitHalf kind={kind('add')} lineNo={right?.newNo} text={right?.text} gutter={gutter} divider />
      </div>
    )
  }
  const { line } = row
  return (
    <div
      data-index={index}
      ref={measure}
      className={cn(
        'flex min-w-0 items-stretch text-(--color-text)',
        wrap ? 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]' : 'whitespace-pre',
        line.kind === 'add' && 'bg-(--color-diff-add-bg) text-(--color-diff-add-text)',
        line.kind === 'del' && 'bg-(--color-diff-del-bg) text-(--color-diff-del-text)',
      )}
    >
      <div data-find-skip="" className="flex shrink-0 select-none border-r border-(--color-border)/40 bg-inherit text-right text-xs md:text-meta phone:text-meta text-(--color-text-subtle)">
        <span className="py-0.5 pr-1.5 whitespace-nowrap" style={{ width: gutter }}>{line.lineNo}</span>
      </div>
      <DiffMark kind={line.kind} />
      <pre className={cn('m-0 flex-1 py-0.5 pr-2 pl-1', wrap ? 'min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]' : 'whitespace-pre')}>{line.text}</pre>
    </div>
  )
}

/**
 * One side of a split diff row: its line number and text, tinted like the
 * unified row (``empty`` is the blank half beside a one-sided change).
 * ``divider`` draws the rule between the old and the new column.
 */
function SplitHalf({ kind, lineNo, text, gutter, divider = false }: { kind: 'add' | 'del' | 'ctx' | 'empty'; lineNo?: number; text?: string; gutter: string; divider?: boolean }) {
  return (
    <div
      data-split-side={kind}
      className={cn(
        'flex min-w-0 items-stretch text-(--color-text)',
        divider && 'border-l border-(--color-border)/40',
        kind === 'add' && 'bg-(--color-diff-add-bg) text-(--color-diff-add-text)',
        kind === 'del' && 'bg-(--color-diff-del-bg) text-(--color-diff-del-text)',
        kind === 'empty' && 'bg-(--bg-page)',
      )}
    >
      <div data-find-skip="" className="flex shrink-0 select-none border-r border-(--color-border)/40 bg-inherit text-right text-xs md:text-meta text-(--color-text-subtle)">
        <span className="py-0.5 pr-1.5 whitespace-nowrap" style={{ width: gutter }}>{lineNo}</span>
      </div>
      <DiffMark kind={kind === 'empty' ? 'ctx' : kind} />
      <pre className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words py-0.5 pr-2 pl-1 [overflow-wrap:anywhere]">{text}</pre>
    </div>
  )
}
