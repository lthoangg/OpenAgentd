/**
 * A .csv, .tsv or .psv file as a table: its first row is the header, which
 * stays at the top. Cells wrap, so nothing is cut off, and a long file draws
 * only the rows near view (``LineWindow``). Rows are laid out one by one, so
 * every column's width comes from its longest text in the whole file.
 */
import { formatInt } from '@/utils/format'
import { useCallback, useMemo, useRef } from 'react'
import { Table2 } from 'lucide-react'
import { EmptyState } from '@/components/ui/empty-state'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { cn } from '@/lib/utils'
import { delimiterFor, parseDelimited } from '@/utils/delimited'
import { LineWindow } from './LineWindow'
import type { LineWindowHandle } from './LineWindow'
import { findShortcut, ViewerFind } from './ViewerFind'
import { findFolded } from '@/lib/text/fold-text'

/** Rows read to tell a column of numbers. */
const SAMPLE_ROWS = 300
const MIN_COLUMN_CH = 5
const MAX_COLUMN_CH = 40
/** Columns drawn: rows are windowed, columns are not. */
const MAX_TABLE_COLUMNS = 100
/** One line of 12px text and the cell's padding. */
const ROW_HEIGHT_PX = 25

const NUMBER = /^[-+]?[$€£¥]?\d[\d,. ]*%?$/

interface Column {
  /** Width of the text, in characters. */
  ch: number
  numeric: boolean
}

function readColumns(rows: readonly string[][], count: number): Column[] {
  const sample = rows.slice(1, SAMPLE_ROWS)
  return Array.from({ length: count }, (_, column) => {
    let ch = MIN_COLUMN_CH
    for (const row of rows) {
      const cell = row[column] ?? ''
      if (cell.length <= ch) continue
      ch = Math.min(MAX_COLUMN_CH, cell.split('\n').reduce((longest, line) => Math.max(longest, line.length), ch))
      if (ch === MAX_COLUMN_CH) break
    }
    const values = sample.map((row) => (row[column] ?? '').trim()).filter(Boolean)
    return {
      ch,
      numeric: values.length > 0 && values.every((value) => NUMBER.test(value)),
    }
  })
}

/** The cell of ``row`` that holds the ``nth`` occurrence of ``query``. */
function cellOfMatch(row: readonly string[], query: string, nth: number): number {
  let left = nth
  for (const [column, cell] of row.entries()) {
    left -= findFolded(cell, query).length
    if (left < 0) return column
  }
  return 0
}

export function DelimitedTable({ name, ext, content, scrollKey, findOpen, onFindOpenChange }: {
  /** The file's name, which names the table. */
  name: string
  ext: string
  content: string
  /** Keeps the reading position across tab switches (``useScrollMemory``). */
  scrollKey: string
  findOpen: boolean
  onFindOpenChange: (open: boolean) => void
}) {
  const rows = useMemo(() => parseDelimited(content, delimiterFor(ext, content)), [content, ext])
  const total = useMemo(() => rows.reduce((most, row) => Math.max(most, row.length), 0), [rows])
  const shown = Math.min(total, MAX_TABLE_COLUMNS)
  const columns = useMemo(() => readColumns(rows, shown), [rows, shown])
  const body = useMemo(() => rows.slice(1), [rows])
  const scrollEl = useRef<HTMLDivElement>(null)
  const headerEl = useRef<HTMLDivElement>(null)
  const windowRef = useRef<LineWindowHandle>(null)
  const scrollRef = useScrollMemory(scrollKey, scrollEl)
  const findRoot = useCallback(() => scrollEl.current, [])
  // One text per row, its cells on lines of their own, so a match never spans two.
  const findTexts = useMemo(() => (findOpen ? body.map((row) => row.slice(0, shown).join('\n')) : []), [findOpen, body, shown])

  if (rows.length === 0) return <EmptyState icon={Table2} title="This file has no rows" />

  const numberCh = String(body.length).length
  const cells = (row: readonly string[], role: 'cell' | 'columnheader') => columns.map((column, index) => (
    <span
      key={index}
      role={role}
      className={cn('box-content shrink-0 whitespace-pre-wrap break-words px-3 py-1', column.numeric && 'text-right tabular-nums')}
      style={{ width: `${column.ch}ch` }}
    >
      {/* The weight is on the text alone: on the cell it would widen ``ch``. */}
      {role === 'columnheader' ? <b className="font-semibold">{row[index] ?? ''}</b> : row[index] ?? ''}
    </span>
  ))
  const rowNumber = (value: string) => (
    <span className="box-content shrink-0 select-none py-1 pl-3 pr-1 text-right tabular-nums text-(--color-text-muted)" style={{ width: `${numberCh}ch` }} aria-hidden="true" data-find-skip="">
      {value}
    </span>
  )
  /** The match's row to the middle, and its column into view when it is off to a side. */
  const reveal = (index: number, nth: number, query: string) => {
    windowRef.current?.reveal(index)
    const scroller = scrollEl.current
    const column = headerEl.current?.querySelectorAll<HTMLElement>('[role="columnheader"]')[cellOfMatch(body[index], query, nth)]
    if (!scroller || !column) return
    const view = scroller.getBoundingClientRect()
    const box = column.getBoundingClientRect()
    if (box.left < view.left) scroller.scrollLeft += box.left - view.left
    else if (box.right > view.right) scroller.scrollLeft += Math.min(box.right - view.right, box.left - view.left)
  }

  return (
    <div className="flex h-full min-h-0 flex-col" onKeyDown={findShortcut(() => onFindOpenChange(true))}>
      {findOpen && (
        <ViewerFind
          label="Find in file"
          texts={findTexts}
          root={findRoot}
          onReveal={reveal}
          onClose={() => {
            onFindOpenChange(false)
            scrollEl.current?.focus()
          }}
          // Above the table, not over it: it would hide the header.
          className="m-2 shrink-0 self-end"
        />
      )}
      {total > shown && (
        <p className="shrink-0 border-b border-(--color-border-subtle) px-3 py-2 text-xs text-(--color-text-muted)">
          Showing the first {shown} of {formatInt(total)} columns. Source has them all.
        </p>
      )}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto overscroll-contain text-xs text-(--color-text)"
        data-scroll-capture="true"
        tabIndex={-1}
      >
        <div role="table" aria-label={name} aria-rowcount={rows.length} aria-colcount={total} className="w-max min-w-full">
          <div ref={headerEl} role="row" aria-rowindex={1} className="sticky top-0 z-10 flex border-b border-(--color-border) bg-(--bg-key) text-(--color-text)">
            {rowNumber('')}
            {cells(rows[0], 'columnheader')}
          </div>
          <LineWindow
            count={body.length}
            estimateSize={ROW_HEIGHT_PX}
            handle={windowRef}
            renderRow={(index, measure) => (
              <div key={index} role="row" aria-rowindex={index + 2} data-index={index} ref={measure} className="flex border-b border-(--color-border-subtle)">
                {rowNumber(String(index + 1))}
                {cells(body[index], 'cell')}
              </div>
            )}
          />
        </div>
      </div>
    </div>
  )
}
