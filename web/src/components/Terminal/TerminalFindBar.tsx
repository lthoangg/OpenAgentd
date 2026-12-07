/**
 * TerminalFindBar — find in the terminal's scrollback (⌘F / Ctrl+Shift+F).
 *
 * A small bar over the top-right of the terminal, like TranscriptFind: type
 * to highlight every match, Enter / Shift+Enter (or the arrows) to step,
 * Escape to close. ``search`` is xterm's SearchAddon; its result events give
 * the "3 of 12" count, which needs the decoration options.
 *
 * On a phone (``wide``) the bar spans the terminal and its field reads at
 * 16px, so iOS does not zoom the page as it takes focus.
 */
import { useEffect, useRef, useState } from 'react'
import { CaseSensitive } from 'lucide-react'

import { cn } from '@/lib/utils'
import { FindBar } from '@/components/ui/find-bar'
import { FindBarButton } from '@/components/ui/find-bar-buttons'
import { formatMatchStatus, searchDecorations, type TerminalSearch } from './terminal-search'
import type { TerminalResolvedTheme } from './terminal-themes'

interface TerminalFindBarProps {
  search: TerminalSearch
  theme: TerminalResolvedTheme
  onClose: () => void
  /** Query to start from, e.g. the terminal's current selection. */
  initialQuery?: string
  /** Bump to move focus back into the input (find pressed while already open). */
  focusSignal?: number
  /** Span the terminal's width (a phone). */
  wide?: boolean
}

export function TerminalFindBar({ search, theme, onClose, initialQuery = '', focusSignal = 0, wide = false }: TerminalFindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(initialQuery)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [results, setResults] = useState({ index: -1, count: 0 })

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusSignal])

  useEffect(() => {
    const subscription = search.onDidChangeResults(({ resultIndex, resultCount }) => {
      setResults({ index: resultIndex, count: resultCount })
    })
    return () => {
      subscription.dispose()
      search.clearDecorations()
    }
  }, [search])

  const options = (incremental: boolean, matchCase = caseSensitive) => ({
    caseSensitive: matchCase,
    incremental,
    decorations: searchDecorations(theme),
  })

  const run = (next: string, matchCase: boolean) => {
    if (next === '') {
      search.clearDecorations()
      setResults({ index: -1, count: 0 })
      return
    }
    search.findNext(next, options(true, matchCase))
  }

  // A seed query (the selection) searches straight away, once per search addon.
  const seedRef = useRef({ query: initialQuery, theme })
  useEffect(() => {
    const { query: seed, theme: seedTheme } = seedRef.current
    if (seed) search.findNext(seed, { caseSensitive: false, incremental: true, decorations: searchDecorations(seedTheme) })
  }, [search])

  const step = (backwards: boolean) => {
    if (query === '') return
    if (backwards) search.findPrevious(query, options(false))
    else search.findNext(query, options(false))
  }

  const status = formatMatchStatus(query, results.index, results.count)

  return (
    <FindBar
      label="Find in terminal"
      query={query}
      onQueryChange={(next) => {
        setQuery(next)
        run(next, caseSensitive)
      }}
      status={status}
      onPrevious={() => step(true)}
      onNext={() => step(false)}
      onClose={onClose}
      stepDisabled={query === ''}
      inputRef={inputRef}
      wide={wide}
      tools={
        <FindBarButton
          className={cn(caseSensitive && 'bg-(--bg-key) text-(--color-text) hover:bg-(--color-fill-key-hover)')}
          aria-label="Match case"
          aria-pressed={caseSensitive}
          onClick={() => {
            setCaseSensitive(!caseSensitive)
            run(query, !caseSensitive)
          }}
        >
          <CaseSensitive size={14} aria-hidden="true" />
        </FindBarButton>
      }
    />
  )
}
