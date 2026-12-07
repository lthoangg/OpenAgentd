/**
 * A text file in the dock: line-numbered, syntax-highlighted source with
 * line selection and line comments, or rendered markdown. A long file draws
 * only the lines near view (``LineWindow``).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, memo } from 'react'
import { FileText, Plus } from 'lucide-react'
import { DockLinesSkeleton } from '@/components/WorkspacePanel/DockSkeleton'
import { codingWorkspaceFileUrl } from '@/api/client'
import { cn } from '@/lib/utils'
import { EmptyState } from '@/components/ui/empty-state'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { useFileRevealStore } from '@/stores/useFileRevealStore'
import { formatBytes } from '@/utils/format'
import { highlightLines } from '@/utils/code-highlight'
import { highlightLinesAsync, plainLines, SYNC_HIGHLIGHT_BYTES } from '@/utils/highlight-async'
import { MarkdownBlock } from '@/utils/markdown'
import { parseFrontmatter } from '../file-viewer/frontmatter'
import { FrontmatterTable } from '../file-viewer/FrontmatterTable'
import { LoadError } from '@/components/ui/load-error'
import { DeletedFilePreview } from './DeletedFilePreview'
import { extOf, MAX_TEXT_PREVIEW_BYTES } from './file-kind'
import type { MarkdownView } from './file-kind'
import { LineWindow } from './LineWindow'
import type { LineWindowHandle } from './LineWindow'
import { findShortcut, ViewerFind } from './ViewerFind'
import { FILE_TEXT_LOADING, fileTextStep, shownText } from './file-text-state'
import type { WorkspaceFileInfo } from '@/api/types'

/** Fewest characters the line-number gutter is wide; it grows for longer files. */
const MIN_GUTTER_CH = 4
/** 12px text at leading-relaxed. */
const LINE_HEIGHT_PX = 19.5

/**
 * Map file extensions to the grammar names in ``utils/code-highlight``.
 *
 * Covers the TEXT_EXTENSIONS that have a grammar, plus a few extras. Anything
 * else falls back to plaintext — the highlighter escapes and returns the
 * source unstyled rather than throwing.
 */
const EXT_TO_LANG: Record<string, string> = {
  // Web
  ts: 'ts', tsx: 'tsx', mts: 'ts', cts: 'ts', js: 'js', jsx: 'jsx',
  mjs: 'js', cjs: 'js',
  html: 'html', htm: 'html', css: 'css', scss: 'scss', sass: 'scss', less: 'scss',
  // Component files are markup with embedded script/style; the HTML grammar
  // is the closest fit without a dedicated one.
  astro: 'html', svelte: 'html', vue: 'html',
  // Data / config
  json: 'json', jsonc: 'json', json5: 'json', jsonl: 'json', ndjson: 'json', ipynb: 'json',
  yaml: 'yaml', yml: 'yaml',
  toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', env: 'env',
  xml: 'html', xsd: 'html', plist: 'html', svg: 'html',
  // Markup / docs
  md: 'markdown', markdown: 'markdown', mdx: 'markdown', rst: 'plaintext',
  // Shell
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell',
  // Systems / compiled
  rs: 'rust', go: 'go', c: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', h: 'cpp', hpp: 'cpp',
  java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
  // Scripting
  py: 'python', pyi: 'python', rb: 'ruby', php: 'php',
  // Query
  sql: 'sql', graphql: 'graphql', gql: 'graphql',
  // Build / infra — highlightable because chat and the viewer share one
  // grammar registry.
  dockerfile: 'dockerfile', mk: 'makefile', diff: 'diff', patch: 'diff',
  // Data files
  csv: 'csv', tsv: 'csv', log: 'plaintext', txt: 'plaintext',
  gitignore: 'plaintext',
}

/**
 * Resolve a relative media path in a workspace markdown file against the
 * file's folder, as a workspace file URL. ``/x`` is workspace-root relative.
 */
function workspaceMediaResolver(workspace: string, filePath: string): (src: string) => string {
  const folder = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')).split('/') : []
  return (src) => {
    let path = src.replace(/[?#].*$/, '')
    try {
      path = decodeURIComponent(path)
    } catch {
      // Keep the raw path; the server reports it missing.
    }
    const parts = path.startsWith('/') ? [] : [...folder]
    for (const segment of path.split('/')) {
      if (!segment || segment === '.') continue
      if (segment === '..') parts.pop()
      else parts.push(segment)
    }
    return codingWorkspaceFileUrl(workspace, parts.join('/'))
  }
}

function LineGutter({ value, widthCh }: { value: number; widthCh: number }) {
  return (
    <span
      className="inline-block shrink-0 select-none text-right tabular-nums text-(--color-text-subtle)"
      style={{ width: `${widthCh}ch` }}
      aria-hidden="true"
      data-find-skip=""
    >
      {value}
    </span>
  )
}

// Memoized so re-selection of a line doesn't re-render every other line.
// Token text is HTML-escaped by the highlighter before it gets here.
const HighlightedCode = memo(function HighlightedCode({ html }: { html: string }) {
  return <span className="min-w-0 flex-1" dangerouslySetInnerHTML={{ __html: html || ' ' }} />
})

/** One file line. Memoized: a selection change re-renders only lines it flips. */
const FileLine = memo(function FileLine({
  lineNo,
  html,
  selected,
  comment,
  measure,
  gutterCh,
}: {
  lineNo: number
  html: string
  selected: boolean
  /** Set on the last selected line: shows the add-comment button. */
  comment: { start: number; end: number; onAdd: (start: number, end: number) => void } | null
  measure: ((el: Element | null) => void) | undefined
  /** Gutter width in characters: the digits of the file's last line number. */
  gutterCh: number
}) {
  return (
    <div
      data-line={lineNo}
      data-index={lineNo - 1}
      ref={measure}
      className={cn(
        'relative flex w-full items-start gap-3 whitespace-pre-wrap break-words px-3 text-left text-(--color-text-2)',
        selected && 'bg-(--bg-key)',
      )}
    >
      {comment ? (
        <span className="absolute top-1 z-10" style={{ left: `calc(0.75rem + ${gutterCh}ch + 0.25rem)` }}>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation()
                  comment.onAdd(comment.start, comment.end)
                }}
                className="flex h-4 w-4 items-center justify-center rounded-xs bg-(--bg-card) text-(--color-text-muted) shadow-(--shadow-depth) hover:bg-(--color-fill-hover) hover:text-(--color-text)"
                aria-label={comment.start === comment.end ? `Add comment for line ${comment.start}` : `Add comment for lines ${comment.start}-${comment.end}`}
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            }
          />
          <TooltipContent>{comment.start === comment.end ? `Comment line ${comment.start}` : `Comment lines ${comment.start}-${comment.end}`}</TooltipContent>
        </Tooltip>
        </span>
      ) : null}
      {/* Mouse handling is delegated to the scroller (``data-select-line``). */}
      <button type="button" data-select-line={lineNo} className="shrink-0" aria-label={`Select line ${lineNo}`}>
        <LineGutter value={lineNo} widthCh={gutterCh} />
      </button>
      <HighlightedCode html={html} />
    </div>
  )
})

function findLineElement(node: Node | null): HTMLElement | null {
  let curr: Node | null = node
  while (curr && curr !== document.body) {
    if (curr instanceof HTMLElement && curr.hasAttribute('data-line')) {
      return curr
    }
    curr = curr.parentNode
  }
  return null
}

export function TextPreview({
  workspace,
  file,
  onAddComment,
  markdownView = 'source',
  findRequest = 0,
}: {
  workspace: string
  file: WorkspaceFileInfo
  onAddComment?: (path: string, startLine: number, endLine: number) => void
  /** ``rendered`` shows markdown as prose; the source view keeps line tools. */
  markdownView?: MarkdownView
  /** Bumped to open Find in file (a toolbar button). */
  findRequest?: number
}) {
  const tooLarge = file.size > MAX_TEXT_PREVIEW_BYTES
  const rendered = markdownView === 'rendered'
  // The file's text: loading, shown, or failed (file-text-state).
  const [fileContents, sendFileText] = useReducer(fileTextStep, FILE_TEXT_LOADING)
  const content = shownText(fileContents)
  // Retry on a failed load: bumping it runs the fetch again.
  const [attempt, setAttempt] = useState(0)
  const [selection, setSelection] = useState<{ anchor: number; focus: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const deleted = file.deleted === true
  const containerRef = useRef<HTMLDivElement>(null)
  const windowRef = useRef<LineWindowHandle>(null)
  const sourceScrollEl = useRef<HTMLDivElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  useEffect(() => {
    if (findRequest > 0) setFindOpen(true)
  }, [findRequest])
  // Each view of the file keeps its own place across tab switches.
  const renderedScrollRef = useScrollMemory(`file:${workspace}:${file.path}:rendered`)
  const sourceScrollRef = useScrollMemory(`file:${workspace}:${file.path}:source`, sourceScrollEl)
  const findRoot = useCallback(() => sourceScrollEl.current, [])

  useEffect(() => {
    const handleMouseUp = (e: MouseEvent | TouchEvent) => {
      if (dragging) return

      const target = e.target as HTMLElement
      const isInside = containerRef.current?.contains(target)

      // If clicking a button inside our container, keep the selection
      if (isInside && target.closest('button')) {
        return
      }

      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) {
        setSelection(null)
        return
      }

      try {
        const range = sel.getRangeAt(0)
        // If selection is not collapsed, check if it's within our container
        if (!containerRef.current?.contains(range.commonAncestorContainer)) {
          setSelection(null)
          return
        }

        const startLineEl = findLineElement(range.startContainer)
        const endLineEl = findLineElement(range.endContainer)

        if (startLineEl && endLineEl) {
          const lineA = parseInt(startLineEl.getAttribute('data-line') || '', 10)
          const lineB = parseInt(endLineEl.getAttribute('data-line') || '', 10)
          if (!isNaN(lineA) && !isNaN(lineB)) {
            setSelection({ anchor: lineA, focus: lineB })
          }
        }
      } catch {
        setSelection(null)
      }
    }

    document.addEventListener('mouseup', handleMouseUp)
    document.addEventListener('touchend', handleMouseUp)
    return () => {
      document.removeEventListener('mouseup', handleMouseUp)
      document.removeEventListener('touchend', handleMouseUp)
    }
  }, [dragging])

  useEffect(() => {
    if (tooLarge || deleted) return
    let cancelled = false
    fetch(codingWorkspaceFileUrl(workspace, file.path))
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.text()
      })
      .then((text) => {
        if (!cancelled) sendFileText({ type: 'loaded', text })
      })
      .catch((e) => {
        if (!cancelled) sendFileText({ type: 'failed', message: e instanceof Error ? e.message : String(e) })
      })
    return () => {
      cancelled = true
    }
    // ``mtime`` and ``size`` come from the workspace listing, which reloads
    // when a file changes on disk or the agent edits it: the open file is
    // read again then, the shown text staying up until the new one arrives.
  }, [workspace, file.path, file.mtime, file.size, tooLarge, deleted, attempt])

  // Highlight the full content, split into per-line HTML strings. Small files
  // highlight synchronously; large ones show plain lines at once and swap in
  // the highlighted ones from a worker (see ``highlight-async.ts``). Both have
  // the same line count, so selections and reveals are unaffected. Nothing is
  // highlighted while markdown shows rendered.
  // Must be above early returns to satisfy Rules of Hooks.
  const ext = extOf(file.name)
  const lang = EXT_TO_LANG[ext]
  const source = rendered ? null : content
  const large = source !== null && source.length > SYNC_HIGHLIGHT_BYTES
  const syncLines = useMemo(
    () => (source === null ? [] : large ? plainLines(source) : highlightLines(source, lang)),
    [source, lang, large],
  )
  const [asyncLines, setAsyncLines] = useState<{ content: string; lines: string[] } | null>(null)
  useEffect(() => {
    if (source === null || !large) return
    let stale = false
    void highlightLinesAsync(source, lang).then((lines) => {
      if (!stale) setAsyncLines({ content: source, lines })
    })
    return () => {
      stale = true
    }
  }, [source, lang, large])
  const highlightedLines = asyncLines && asyncLines.content === source ? asyncLines.lines : syncLines
  // Find searches the plain text of every line, drawn or not.
  const findTexts = useMemo(() => (source === null ? [] : source.split('\n')), [source])

  const resolveMediaSrc = useMemo(() => workspaceMediaResolver(workspace, file.path), [workspace, file.path])
  // Leading YAML frontmatter renders as a key/value table above the body,
  // not as markdown (a stray rule and heading). The Source view keeps it.
  const markdown = useMemo(() => (rendered && content !== null ? parseFrontmatter(content) : null), [rendered, content])

  // A clicked ``path:line`` or ``path:start-end`` selects those lines and
  // centres them, once loaded. A rendered markdown file leaves the request
  // for its source view (the file tab switches to it).
  const revealRequest = useFileRevealStore((s) => (s.request?.path === file.path ? s.request : null))
  useEffect(() => {
    if (!revealRequest || highlightedLines.length === 0) return
    useFileRevealStore.getState().consume(revealRequest.key)
    const line = Math.min(revealRequest.line, highlightedLines.length)
    const endLine = Math.min(revealRequest.endLine ?? line, highlightedLines.length)
    setSelection({ anchor: line, focus: endLine })
    windowRef.current?.reveal(line - 1, endLine - 1)
  }, [highlightedLines.length, revealRequest])

  if (deleted) {
    return <DeletedFilePreview />
  }

  if (tooLarge) {
    return (
      <EmptyState
        icon={FileText}
        title="File too large to preview"
        body={`${formatBytes(file.size)}. The limit is ${formatBytes(MAX_TEXT_PREVIEW_BYTES)}.`}
      />
    )
  }
  // The file's lines on their way, where they will be (Rulebook 10).
  if (fileContents.kind === 'loading') return <DockLinesSkeleton label="Loading file" lines={8} className="oa-fade-in-late px-4 py-3" />
  if (fileContents.kind === 'failed') {
    if (fileContents.message.includes('404')) return <EmptyState icon={FileText} title="File no longer exists" />
    return (
      <LoadError
        message="Couldn't load the file."
        onRetry={() => {
          sendFileText({ type: 'retry' })
          setAttempt((n) => n + 1)
        }}
        className="m-3"
      />
    )
  }
  if (content === null) return null
  if (markdown !== null) {
    return (
      <div
        ref={renderedScrollRef}
        className="h-full min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y px-4 py-3"
        data-scroll-capture="true"
        tabIndex={-1}
      >
        {/* `oa-reading` (index.css): the Plan tab's column, max-w-3xl and an
            88ch measure in a maximized dock, so prose never spans the dock. */}
        <div className="oa-reading mx-auto max-w-3xl">
          {markdown.raw !== null && <FrontmatterTable fields={markdown.fields} raw={markdown.raw} />}
          <MarkdownBlock content={markdown.body} resolveMediaSrc={resolveMediaSrc} allowHtml />
        </div>
      </div>
    )
  }
  const selectedStart = selection ? Math.min(selection.anchor, selection.focus) : null
  const selectedEnd = selection ? Math.max(selection.anchor, selection.focus) : null
  const gutterLine = (target: EventTarget) => {
    const button = (target as HTMLElement).closest?.('[data-select-line]')
    return button ? Number(button.getAttribute('data-select-line')) : null
  }
  // Delegated from every line's gutter button, so lines carry no handlers.
  const handleMouseDown = (event: React.MouseEvent) => {
    const line = gutterLine(event.target)
    if (line === null) return
    event.preventDefault()
    setSelection({ anchor: line, focus: line })
    setDragging(true)
  }
  const handleMouseOver = (event: React.MouseEvent) => {
    if (!dragging) return
    const line = gutterLine(event.target)
    if (line !== null) setSelection((prev) => (prev && prev.focus !== line ? { ...prev, focus: line } : prev))
  }
  const gutterCh = Math.max(MIN_GUTTER_CH, String(highlightedLines.length).length)
  const comment = selectedStart !== null && selectedEnd !== null
    ? { start: selectedStart, end: selectedEnd, onAdd: (start: number, end: number) => onAddComment?.(file.path, start, end) }
    : null
  const renderRow = (index: number, measure: ((el: Element | null) => void) | undefined) => {
    const lineNo = index + 1
    return (
      <FileLine
        key={index}
        lineNo={lineNo}
        html={highlightedLines[index]}
        selected={selectedStart !== null && selectedEnd !== null && lineNo >= selectedStart && lineNo <= selectedEnd}
        comment={comment && lineNo === comment.end ? comment : null}
        measure={measure}
        gutterCh={gutterCh}
      />
    )
  }
  return (
    <div
      ref={containerRef}
      className="relative flex h-full min-h-0 flex-col"
      onMouseLeave={() => setDragging(false)}
      onMouseUp={() => setDragging(false)}
      onKeyDown={findShortcut(() => setFindOpen(true))}
    >
      {findOpen && (
        <ViewerFind
          label="Find in file"
          texts={findTexts}
          root={findRoot}
          onReveal={(row) => windowRef.current?.reveal(row)}
          onClose={() => {
            setFindOpen(false)
            sourceScrollEl.current?.focus()
          }}
          className="absolute right-3 top-2"
        />
      )}
      <div
        ref={sourceScrollRef}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y font-mono text-xs leading-relaxed"
        data-scroll-capture="true"
        data-select-container
        tabIndex={-1}
        onMouseDown={handleMouseDown}
        onMouseOver={handleMouseOver}
      >
        <LineWindow count={highlightedLines.length} estimateSize={LINE_HEIGHT_PX} renderRow={renderRow} handle={windowRef} />
      </div>
    </div>
  )
}
