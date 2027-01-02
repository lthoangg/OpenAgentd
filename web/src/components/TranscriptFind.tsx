/**
 * TranscriptFind — find in session (⌘F from the chat).
 *
 * A small bar at the top of the chat column, like an editor's find widget:
 * type to count the matches in the transcript on screen, Enter / Shift+Enter
 * (or the arrows) to step through them, Escape to close. Matches are painted
 * with the CSS Custom Highlight API where the engine has it, so the
 * transcript's DOM is never touched; elsewhere the current match is scrolled
 * to only. Earlier turns that are not loaded are not searched.
 */
import { useEffect, useMemo, useRef, useState } from 'react'

import { prefersReducedMotion } from '@/lib/motion'
import { FindBar } from '@/components/ui/find-bar'
import { findFolded } from '@/lib/text/fold-text'

const MAX_MATCHES = 1000
const HIGHLIGHT_ALL = 'oa-find'
const HIGHLIGHT_CURRENT = 'oa-find-current'

export interface HighlightRegistry {
  set: (name: string, value: unknown) => void
  delete: (name: string) => void
}

export function highlights(): HighlightRegistry | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS
  const Ctor = (globalThis as { Highlight?: unknown }).Highlight
  return css?.highlights && typeof Ctor === 'function' ? css.highlights : null
}

export function makeHighlight(ranges: Range[]): unknown {
  const Ctor = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight
  return new Ctor(...ranges)
}

/** Every occurrence of ``query`` in ``root``'s text, without case or accents. */
export function findRanges(root: Element, query: string): Range[] {
  if (!query) return []
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest('[data-find-skip], script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  for (let node = walker.nextNode(); node && ranges.length < MAX_MATCHES; node = walker.nextNode()) {
    for (const [start, end] of findFolded(node.nodeValue ?? '', query).slice(0, MAX_MATCHES - ranges.length)) {
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, end)
      ranges.push(range)
    }
  }
  return ranges
}

function transcriptRoot(): Element | null {
  return document.querySelector('#main .oa-chat-scroll')
}

export function TranscriptFind({ onClose }: { onClose: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [current, setCurrent] = useState(0)
  // Bumped when the transcript changes under an open bar (a streaming turn).
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  useEffect(() => {
    const root = transcriptRoot()
    if (!root || typeof MutationObserver === 'undefined') return
    let timer = 0
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setRevision((value) => value + 1), 250)
    })
    observer.observe(root, { subtree: true, childList: true, characterData: true })
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [])

  const ranges = useMemo(() => {
    // ``revision`` re-runs the search when the transcript changes.
    void revision
    const root = transcriptRoot()
    return root ? findRanges(root, query) : []
  }, [query, revision])
  const count = ranges.length
  const index = count === 0 ? 0 : Math.min(current, count - 1)

  // Stepping between matches of the same search glides to the next one;
  // a new search (each key typed) jumps, so typing never trails a glide.
  // Matches found again because the transcript changed move nothing: a
  // streaming turn would keep taking the view back to the match.
  const shownRef = useRef({ query, index })
  useEffect(() => {
    const registry = highlights()
    const range = ranges[index]
    if (registry) {
      registry.set(HIGHLIGHT_ALL, makeHighlight(ranges))
      registry.set(HIGHLIGHT_CURRENT, makeHighlight(range ? [range] : []))
    }
    const shown = shownRef.current
    shownRef.current = { query, index }
    if (shown.query === query && shown.index === index) return
    const stepping = shown.query === query
    const behavior: ScrollBehavior = stepping && !prefersReducedMotion() ? 'smooth' : 'auto'
    range?.startContainer.parentElement?.scrollIntoView?.({ block: 'center', behavior })
  }, [ranges, index, query])
  useEffect(() => () => {
    const registry = highlights()
    registry?.delete(HIGHLIGHT_ALL)
    registry?.delete(HIGHLIGHT_CURRENT)
  }, [])

  const step = (delta: number) => {
    if (count === 0) return
    setCurrent((index + delta + count) % count)
  }

  const status = query === '' ? '' : count === 0 ? 'No results' : `${index + 1} of ${count}${count >= MAX_MATCHES ? '+' : ''}`

  return (
    <FindBar
      label="Find in session"
      query={query}
      onQueryChange={(next) => { setQuery(next); setCurrent(0) }}
      status={status}
      onPrevious={() => step(-1)}
      onNext={() => step(1)}
      onClose={onClose}
      stepDisabled={count === 0}
      inputRef={inputRef}
      className="absolute right-4 top-2 z-20"
    />
  )
}
