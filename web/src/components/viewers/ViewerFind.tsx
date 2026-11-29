/**
 * Find in a file or diff (⌘F / Ctrl+F with the viewer focused).
 *
 * A long viewer draws only the rows near view (``LineWindow``), so the
 * browser's find-in-page cannot reach the rest. This bar searches the rows'
 * text instead: every match is counted, Enter / Shift+Enter (or the arrows)
 * step through them and bring the current one's row into view, Escape
 * closes. The matches on drawn rows are painted with the CSS Custom
 * Highlight API (as Find in Session does), repainted as rows scroll in.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import { cn } from '@/lib/utils'
import { FindBarButtons } from '@/components/ui/find-bar-buttons'
import { findRanges } from '@/components/TranscriptFind'

const MAX_MATCHES = 10_000
const HIGHLIGHT_ALL = 'oa-viewer-find'
const HIGHLIGHT_CURRENT = 'oa-viewer-find-current'

/** The ``nth`` occurrence of the query in row ``row``'s text. */
export interface LineMatch {
  row: number
  nth: number
}

/** Every case-insensitive occurrence of ``query`` in ``texts``, in order. */
export function findInLines(texts: readonly string[], query: string, max = MAX_MATCHES): LineMatch[] {
  const needle = query.toLowerCase()
  if (!needle) return []
  const matches: LineMatch[] = []
  for (let row = 0; row < texts.length && matches.length < max; row++) {
    const text = texts[row].toLowerCase()
    let nth = 0
    for (let at = text.indexOf(needle); at >= 0 && matches.length < max; at = text.indexOf(needle, at + needle.length)) {
      matches.push({ row, nth: nth++ })
    }
  }
  return matches
}

/** A keydown handler that calls ``open`` on ⌘F / Ctrl+F. */
export function findShortcut(open: () => void) {
  return (event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault(): void; stopPropagation(): void }) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      event.stopPropagation()
      open()
    }
  }
}

interface HighlightRegistry {
  set: (name: string, value: unknown) => void
  delete: (name: string) => void
}

function highlights(): HighlightRegistry | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS
  const Ctor = (globalThis as { Highlight?: unknown }).Highlight
  return css?.highlights && typeof Ctor === 'function' ? css.highlights : null
}

function makeHighlight(ranges: Range[]): unknown {
  const Ctor = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight
  return new Ctor(...ranges)
}

export function ViewerFind({ texts, root, onReveal, onClose, label, className }: {
  /** Each row's searchable text, by row index (``data-index``). */
  texts: readonly string[]
  /** The element holding the drawn rows. */
  root: () => HTMLElement | null
  /** Bring row ``row`` into view. */
  onReveal: (row: number) => void
  onClose: () => void
  /** "Find in file", "Find in diff". */
  label: string
  className?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState(0)
  const matches = useMemo(() => findInLines(texts, query), [texts, query])
  const count = matches.length
  const index = count === 0 ? 0 : Math.min(current, count - 1)
  const match = matches[index] as LineMatch | undefined

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  // The current match's row comes into view.
  const revealRef = useRef(onReveal)
  revealRef.current = onReveal
  useEffect(() => {
    if (match) revealRef.current(match.row)
  }, [match])

  // Paint the matches on the drawn rows, again whenever rows are drawn.
  useEffect(() => {
    const registry = highlights()
    const el = root()
    if (!registry || !el) return
    const rows = new Set(matches.map((m) => m.row))
    const paint = () => {
      const all: Range[] = []
      const currentRanges: Range[] = []
      for (const rowEl of el.querySelectorAll<HTMLElement>('[data-index]')) {
        const row = Number(rowEl.dataset.index)
        if (!rows.has(row)) continue
        const ranges = findRanges(rowEl, query)
        all.push(...ranges)
        if (match && row === match.row && ranges[match.nth]) currentRanges.push(ranges[match.nth])
      }
      registry.set(HIGHLIGHT_ALL, makeHighlight(all))
      registry.set(HIGHLIGHT_CURRENT, makeHighlight(currentRanges))
    }
    paint()
    let frame = 0
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(paint)
    })
    observer.observe(el, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [root, matches, match, query])
  useEffect(() => () => {
    const registry = highlights()
    registry?.delete(HIGHLIGHT_ALL)
    registry?.delete(HIGHLIGHT_CURRENT)
  }, [])

  const step = (delta: number) => {
    if (count === 0) return
    setCurrent((index + delta + count) % count)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      step(event.shiftKey ? -1 : 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } else {
      // ⌘F again selects the query, as in an editor.
      findShortcut(() => inputRef.current?.select())(event)
    }
  }
  const status = query === '' ? '' : count === 0 ? 'No results' : `${index + 1} of ${count}${count >= MAX_MATCHES ? '+' : ''}`

  return (
    <div
      role="search"
      aria-label={label}
      data-find-skip=""
      className={cn('z-20 flex items-center gap-1 rounded-md border border-(--color-border-subtle) bg-(--bg-card) py-1 pl-2 pr-1 font-sans shadow-(--shadow-depth)', className)}
    >
      <input
        ref={inputRef}
        type="search"
        value={query}
        onChange={(event) => { setQuery(event.target.value); setCurrent(0) }}
        onKeyDown={onKeyDown}
        placeholder={label}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        className="h-7 w-44 min-w-0 bg-transparent text-xs text-(--color-text) placeholder-(--color-text-muted) outline-none"
      />
      <span role="status" className={cn('min-w-16 text-right font-mono text-meta tabular-nums text-(--color-text-muted)', !status && 'invisible')}>
        {status}
      </span>
      <FindBarButtons onPrevious={() => step(-1)} onNext={() => step(1)} onClose={onClose} stepDisabled={count === 0} />
    </div>
  )
}
