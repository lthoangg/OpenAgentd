/**
 * Markdown for model-authored text: streamed replies, questions, plans.
 *
 * Model output is untrusted, so it never reaches ``dangerouslySetInnerHTML``
 * as arbitrary HTML: code renders as React text (``HighlightedCode``), math
 * through the controlled KaTeX path in ``markdown-math``, raw HTML through
 * the allowlist in ``readme-html``. The one SVG exception is
 * ``MermaidBlock``. Tables overflow on the ``.oa-table-wrap`` wrapper, never
 * on ``<table>`` itself.
 */

import { Component, createContext, memo, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { Markdown } from '@tanstack/markdown/react'
import { parseMarkdown } from '@tanstack/markdown'
import { streamingMarkdownExtension } from '@tanstack/markdown/extensions/streaming'
import { autolinksExtension } from '@tanstack/markdown/extensions/autolinks'
import { Check, Circle } from 'lucide-react'
import { CopyButton } from '@/components/ui/copy-button'
import { lazySurface } from '@/lib/lazy-surface'
import { CodeBlock } from '@/components/CodeBlock'
import { FileRefCode, FileRefContext, MarkdownLink } from '@/components/FileRefLink'
import { tokenizeCode } from '@/utils/code-highlight'
import { type SafeHtmlOptions, renderSafeHtml, renderSafeWrapper, safeHtmlMarkdownExtension } from '@/utils/readme-html'
import { isRelativeMediaSrc, resolveImageSrc } from '@/utils/media-src'
import { MarkdownImage } from '@/components/media/MarkdownMedia'
import { RemoteHtmlImage } from '@/components/media/RemoteMedia'
import { useSmoothStream } from '@/hooks/useSmoothStream'
import { useClippedEnd } from '@/hooks/use-clipped-end'
import { createMarkdownChunker } from '@/utils/markdown-chunks'
import { settleTail } from '@/utils/markdown-tail'
import { RICH_REPLY_LANG, richReplyFenceBodies } from '@/utils/rich-reply-fence'
import {
  MathBlock,
  MathSpan,
  mathMarkdownExtension,
  MATH_INLINE_SENTINEL,
  MATH_BLOCK_SENTINEL,
} from '@/utils/markdown-math'
import {
  ProposedPlanCard,
  planMarkdownExtension,
  normalizeProposedPlanTags,
} from '@/utils/markdown-plan'

// ── fixNestedFences ───────────────────────────────────────────────────────────

/**
 * Fix nested fenced code blocks for CommonMark.
 *
 * Problem: a ```markdown outer fence gets closed by the first bare ``` inside
 * (e.g. closing ```python inner block) because they're the same length.
 *
 * Fix: walk line-by-line, track nesting depth per fence length, and
 * re-fence any outer block whose body contains backtick runs long enough
 * to close it — using one more backtick than the longest inner run.
 */
export function fixNestedFences(content: string): string {
  // Most streamed prose has no fenced code. Avoid allocating and walking a
  // line array on every display update when nested-fence repair cannot apply.
  if (!content.includes('```')) return content

  const lines = content.split('\n')
  const result: string[] = []
  let i = 0

  while (i < lines.length) {
    const openMatch = lines[i].match(/^(`{3,})(\w*)(.*)$/)
    if (openMatch) {
      const openFence = openMatch[1]
      const lang = openMatch[2]
      const rest = openMatch[3]
      const openLen = openFence.length

      // Me scan forward tracking depth — a bare close fence of same length closes the block
      const bodyLines: string[] = []
      let j = i + 1
      let depth = 1
      while (j < lines.length) {
        const fenceMatch = lines[j].match(/^(`{3,})\s*(\w*).*$/)
        if (fenceMatch) {
          const fLen = fenceMatch[1].length
          if (fLen === openLen) {
            if (fenceMatch[2] === '') {
              depth--
              if (depth === 0) break  // Me found true closer
            } else {
              depth++  // Me nested opener of same length
            }
          }
        }
        bodyLines.push(lines[j])
        j++
      }

      if (depth !== 0 || j >= lines.length) {
        // Me unclosed — emit as-is and move on
        result.push(lines[i])
        i++
        continue
      }

      const body = bodyLines.join('\n')
      // Me find longest backtick run inside body
      const backtickRuns = [...body.matchAll(/`+/g)].map((m) => m[0].length)
      const maxInner = backtickRuns.length > 0 ? Math.max(...backtickRuns) : 0
      if (maxInner >= openLen) {
        // Me re-fence with enough backticks so inner fences can't close the outer block
        const newFence = '`'.repeat(maxInner + 1)
        result.push(newFence + lang + rest)
        result.push(...bodyLines)
        result.push(newFence)
      } else {
        result.push(lines[i])
        result.push(...bodyLines)
        result.push(lines[j])
      }
      i = j + 1
    } else {
      result.push(lines[i])
      i++
    }
  }

  return result.join('\n')
}

const STREAMING_MERMAID_LANGUAGE = 'mermaid-complete'
// Out of the startup bundle, like the renderer it loads to draw with.
const MermaidBlock = lazySurface(() => import('@/utils/MermaidBlock'), 'MermaidBlock')

/**
 * Mark only closed Mermaid fences during a stream, so a finished diagram is
 * drawn without waiting for the whole response while the fence still being
 * written stays code. Follows fixNestedFences' equal-length, bare-closer
 * convention.
 */
function markClosedStreamingMermaidFences(content: string): string {
  if (!/^`{3,}mermaid\s*$/im.test(content)) return content
  const lines = content.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^(`{3,})mermaid\s*$/i)
    if (!open) continue
    const fenceLength = open[1].length
    let depth = 1
    for (let j = i + 1; j < lines.length; j++) {
      const fence = lines[j].match(/^(`{3,})\s*(\w*).*$/)
      if (!fence || fence[1].length !== fenceLength) continue
      if (fence[2] === '') {
        depth--
        if (depth === 0) {
          lines[i] = `${open[1]}${STREAMING_MERMAID_LANGUAGE}`
          i = j
          break
        }
      } else {
        depth++
      }
    }
  }
  return lines.join('\n')
}

// ── HighlightedCode ───────────────────────────────────────────────────────────

/** A fenced code block, syntax-highlighted from a token stream.
 *
 * **Why highlighting lives here rather than in the markdown pipeline**: the
 * renderer re-parses the whole accumulated response on every streamed delta,
 * so a parser-level highlighter (the old ``rehype-highlight`` plugin) re-ran
 * the highlighter over *every* code block in the message on *every* token.
 * Hoisting it into a memoized component keyed on the code text means a fence
 * is highlighted once and then skipped until its content actually changes —
 * only the block still being written costs anything.
 *
 * Tokens become React elements rather than an HTML string, so model-authored
 * code is escaped by React and never reaches ``dangerouslySetInnerHTML``. An
 * unrecognised language tokenises to a single unclassified span, which renders
 * as plain text.
 */
const HighlightedCode = memo(function HighlightedCode({
  code,
  language,
  isStreaming = false,
}: {
  code: string
  language?: string
  isStreaming?: boolean
}) {
  const content = useMemo((): React.ReactNode => {
    if (!language || language === 'plaintext' || isStreaming) {
      return code
    }
    const tokens = tokenizeCode(code, language)
    if (tokens.length === 1 && !tokens[0].className) {
      return tokens[0].value
    }
    return tokens.map((token, index) =>
      token.className ? (
        <span key={index} className={`th-token th-${token.className}`}>
          {token.value}
        </span>
      ) : (
        token.value
      ),
    )
  }, [code, language, isStreaming])

  return (
    <CodeBlock language={language} rawText={code} runnable={!isStreaming}>
      {/*
        Keyed live/done so the spans land under a new parent when the stream
        ends: replacing one string child with thousands of spans in place
        makes React rescan the block's siblings for every insertion (O(n²),
        a visible freeze on a long block). The key stays off ``CodeBlock``,
        so its scroll position and Copy button survive.
      */}
      <span key={isStreaming ? 'live' : 'done'}>{content}</span>
    </CodeBlock>
  )
})

const MarkdownRichContext = createContext<ReadonlySet<string> | null>(null)
const RichReplySourceContext = createContext('')

/** Shown while the view loads, and if it fails: the fence text, never a blank reply. */
function RichReplyCode() {
  const source = useContext(RichReplySourceContext)
  return <HighlightedCode code={source} language={RICH_REPLY_LANG} />
}

const RichReplyView = lazySurface(() => import('@/components/RichReply/RichReply'), 'RichReply', { fallback: <RichReplyCode /> })

class RichReplyBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: Error) {
    console.error('Rich reply failed', error)
  }

  render() {
    return this.state.failed ? <RichReplyCode /> : this.props.children
  }
}

function richBody(codeText: string, bodies: ReadonlySet<string>): string | undefined {
  if (bodies.has(codeText)) return codeText
  if (codeText.endsWith('\n') && bodies.has(codeText.slice(0, -1))) return codeText.slice(0, -1)
  return undefined
}

function RichReplySlot({ source }: { source: string }) {
  return (
    <RichReplySourceContext.Provider value={source}>
      <RichReplyBoundary key={source}>
        <RichReplyView source={source} />
      </RichReplyBoundary>
    </RichReplySourceContext.Provider>
  )
}

function renderCellWithBr(children: React.ReactNode): React.ReactNode {
  if (typeof children === 'string') {
    const regex = /<br\s*\/?>/i
    if (regex.test(children)) {
      const parts = children.split(regex)
      return parts.reduce<React.ReactNode[]>((acc, part, i) => {
        if (i > 0) acc.push(<br key={`br-${i}`} />)
        if (part) acc.push(part)
        return acc
      }, [])
    }
    return children
  }
  if (Array.isArray(children)) {
    return children.map((child, i) => (
      <span key={i}>{renderCellWithBr(child)}</span>
    ))
  }
  if (children && typeof children === 'object' && 'props' in children) {
    const el = children as React.ReactElement<{ children?: React.ReactNode }>
    if (el.props && 'children' in el.props) {
      return {
        ...el,
        props: {
          ...el.props,
          children: renderCellWithBr(el.props.children),
        },
      }
    }
  }
  return children
}

function extractCellText(cell: HTMLTableCellElement): string {
  let text = ''
  function walk(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.nodeValue ?? ''
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if ((node as Element).tagName === 'BR') {
        text += '<br>'
      } else {
        for (let i = 0; i < node.childNodes.length; i++) {
          walk(node.childNodes[i])
        }
      }
    }
  }
  walk(cell)
  return text.trim().replace(/\r?\n/g, '<br>').replace(/\|/g, '\\|')
}

export function tableToMarkdown(table: HTMLTableElement): string {
  const rows = Array.from(table.rows)
  if (rows.length === 0) return ''
  const headerRow = rows[0]
  const headerCells = Array.from(headerRow.cells)
  if (headerCells.length === 0) return ''

  const lines: string[] = []
  lines.push(`| ${headerCells.map(extractCellText).join(' | ')} |`)
  lines.push(
    `| ${headerCells
      .map((c) => {
        const align = c.style.textAlign || c.getAttribute('align')
        if (align === 'center') return ':---:'
        if (align === 'right') return '---:'
        if (align === 'left') return ':---'
        return '---'
      })
      .join(' | ')} |`,
  )
  const colCount = headerCells.length
  for (let i = 1; i < rows.length; i++) {
    const cells = Array.from(rows[i].cells)
    const cellTexts = cells.map(extractCellText)
    while (cellTexts.length < colCount) {
      cellTexts.push('')
    }
    lines.push(`| ${cellTexts.join(' | ')} |`)
  }
  return lines.join('\n')
}

const MarkdownTable = memo(function MarkdownTable(
  props: React.HTMLAttributes<HTMLTableElement>,
) {
  const tableRef = useRef<HTMLTableElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  useClippedEnd(wrapRef)

  return (
    <div className="oa-table-container group/table relative">
      {/* Hidden at rest; hovering this table or focusing the button reveals
          it. Touch has no hover, so it always shows there, in a labelled row
          above the table: floating, it covered the last heading. The named group
          keeps a hovered ancestor `group` (a message row) from revealing it. */}
      <div
        data-copy-skip=""
        className="absolute top-1 right-1 z-10 select-none opacity-0 transition-opacity duration-(--motion-fast) group-hover/table:opacity-100 focus-within:opacity-100 pointer-coarse:static pointer-coarse:flex pointer-coarse:h-7 pointer-coarse:items-center pointer-coarse:justify-between pointer-coarse:opacity-100"
      >
        <span aria-hidden="true" className="hidden text-xs text-(--color-text-muted) pointer-coarse:inline">Table</span>
        {/* Under a mouse it floats over the cells, so it needs a surface. */}
        <CopyButton label="Copy table" text={() => (tableRef.current ? tableToMarkdown(tableRef.current) : '')} className="pointer-fine:bg-(--bg-key)" />
      </div>
      <div ref={wrapRef} className="oa-table-wrap" role="group" aria-label="Table">
        <table ref={tableRef} {...props} />
      </div>
    </div>
  )
})

// ── MarkdownBlock ─────────────────────────────────────────────────────────────

/** Shared prose markdown renderer — handles nested fences with math and syntax highlighting.
 *
 * When ``sessionId`` is provided, bare image paths in ``![alt](path)`` are
 * rewritten to the backend media proxy so agents can reference files they
 * wrote into the workspace (e.g. ``![chart](chart.png)``).  All rendered
 * images enlarge into a full-screen lightbox.
 *
 * While ``isStreaming``, the text is eased in with ``useSmoothStream`` so a
 * chunky stream reads as steady typing, and its unfinished end is drawn as it
 * will look (``markdown-tail.ts``).
 *
 * A message that streams renders as settled chunks plus a live tail
 * (``markdown-chunks.ts``), so each update parses and reconciles only the
 * tail; it keeps that tree after the stream ends, so finished code blocks
 * and media do not remount. A message that never streamed (history)
 * renders whole: it is parsed once anyway.
 */
export const MarkdownBlock = memo(function MarkdownBlock({
  content,
  sessionId,
  isStreaming = false,
  resolveMediaSrc,
  allowHtml = false,
  linksAsText = false,
  richReply = false,
}: {
  content: string
  sessionId?: string
  isStreaming?: boolean
  /**
   * Draw a closed ```oad-ui fence. Off by default: only a turn that finished
   * cleanly sets it, and a quote, a document or the user's own text never does.
   */
  richReply?: boolean
  /**
   * Resolves a relative image/video ``src`` (e.g. against the folder of a
   * workspace ``.md`` file). Absolute, ``data:``, ``blob:`` and ``/api/``
   * sources never reach it. Without it, relative sources resolve against
   * the session workspace (``resolveImageSrc``).
   */
  resolveMediaSrc?: (src: string) => string
  /**
   * Render raw HTML (a workspace README's logo, badges, ``<details>``)
   * through the allowlist in ``readme-html``. Off for agent replies, where
   * tags are text the model is talking about.
   */
  allowHtml?: boolean
  /**
   * Show links and images as their Markdown source instead of anchors and
   * fetched media: for text a user acts on (an ``ask_human`` question), where
   * a disguised link could phish.
   */
  linksAsText?: boolean
}) {
  const components = linksAsText ? MARKDOWN_COMPONENTS_NO_LINKS : MARKDOWN_COMPONENTS
  const smoothedContent = useSmoothStream(content, isStreaming)
  // Live until the reveal catches up: the end of an answer keeps flowing
  // after the stream closes (useSmoothStream), and so do its caret and its
  // open tail chunk.
  const live = isStreaming || smoothedContent !== content
  const displayContent = live ? smoothedContent : content
  // The original reply, not the repaired Markdown, and only once the whole
  // reveal has caught up. A settled chunk must not activate early.
  const richBodies = useMemo(() => {
    if (!richReply || linksAsText || live) return null
    const bodies = richReplyFenceBodies(content)
    return bodies.length ? new Set(bodies) : null
  }, [richReply, linksAsText, live, content])

  // Me: fixNestedFences is pure; memoize so we don't re-walk the whole
  // string on scroll-triggered parent re-renders either.
  const fixedContent = useMemo(
    () => {
      const fixed = fixNestedFences(normalizeProposedPlanTags(live ? settleTail(displayContent) : displayContent))
      return live ? markClosedStreamingMermaidFences(fixed) : fixed
    },
    [displayContent, live],
  )
  const [streamed, setStreamed] = useState(isStreaming)
  if (isStreaming && !streamed) setStreamed(true)
  const [chunk] = useState(() => createMarkdownChunker(parseMarkdownText))
  const chunks = useMemo(
    () => (streamed ? chunk(fixedContent, !live) : null),
    [streamed, chunk, fixedContent, live],
  )

  return (
    <MarkdownStreamingContext.Provider value={live}>
      <MarkdownSessionContext.Provider value={sessionId}>
        <MarkdownMediaContext.Provider value={resolveMediaSrc}>
          <MarkdownRichContext.Provider value={richBodies}>
          {/* `data-streaming` draws the live caret after the last text block (index.css). */}
          <div className="oa-prose text-sm" data-streaming={live ? '' : undefined}>
            {chunks ? (
              chunks.map((c, index) => (
                <MarkdownChunkView key={index} doc={c.doc} live={live && index === chunks.length - 1} components={components} />
              ))
            ) : (
              <Markdown
                extensions={allowHtml ? _HTML_EXTENSIONS : _EXTENSIONS}
                allowHtml={allowHtml}
                frontmatter={false}
                headingIds={false}
                components={components}
              >
                {fixedContent}
              </Markdown>
            )}
          </div>
          </MarkdownRichContext.Provider>
        </MarkdownMediaContext.Provider>
      </MarkdownSessionContext.Provider>
    </MarkdownStreamingContext.Provider>
  )
})

/**
 * One parsed chunk. Settled chunks keep their document, so they skip render.
 * Only the live tail is still being written: a settled chunk renders as
 * finished (highlighted code, drawn diagrams) the moment it settles, rather
 * than every block waiting for the stream to end and landing in one commit.
 */
const MarkdownChunkView = memo(function MarkdownChunkView({
  doc,
  live,
  components,
}: {
  doc: ReturnType<typeof parseMarkdown>
  live: boolean
  components: typeof MARKDOWN_COMPONENTS
}) {
  // Extensions only act while parsing; rendering a parsed document needs
  // just the component map.
  return (
    <MarkdownStreamingContext.Provider value={live}>
      <Markdown components={components}>{doc}</Markdown>
    </MarkdownStreamingContext.Provider>
  )
})

// The renderer creates each ``components`` entry as a component type, so the
// map MUST keep its identities: a rebuilt map unmounts and remounts every
// code block, table cell, image and plan card it rendered. Rebuilt on every
// render, that restarted ``<video>`` buffering on each scroll tick; rebuilt
// when ``isStreaming`` flipped, it reset them all the moment a message
// finished. So the map is a module constant, and the per-message values it
// needs arrive through these contexts instead.
const MarkdownStreamingContext = createContext(false)
const MarkdownSessionContext = createContext<string | undefined>(undefined)
const MarkdownMediaContext = createContext<((src: string) => string) | undefined>(undefined)

// The renderer hands ``pre`` the fence language on ``data-lang`` and the raw
// source as the ``<code>`` element's single string child — no highlighter is
// configured, so nothing has wrapped it in spans yet.
function MarkdownPre(props: React.HTMLAttributes<HTMLPreElement> & { 'data-lang'?: string }) {
  const isStreaming = useContext(MarkdownStreamingContext)
  const richBodies = useContext(MarkdownRichContext)
  const codeEl = props.children as React.ReactElement<{ children?: unknown }>
  const codeText = typeof codeEl?.props?.children === 'string' ? codeEl.props.children : ''
  // ``data-lang`` falls back to "plaintext" for a bare fence, where the
  // old pipeline left the language undefined — and CodeBlock keys its
  // header row off exactly that.
  const rawLanguage = props['data-lang']
  const language = !rawLanguage || rawLanguage === 'plaintext' ? undefined : rawLanguage
  const normalizedLanguage = language?.toLowerCase()
  if (normalizedLanguage === 'math' || normalizedLanguage === 'katex') {
    return <MathBlock math={codeText} />
  }
  // Language alone is not enough: the body has to be one closed top-level fence
  // in the original reply. Anything else, including a quote or a duplicate, stays code.
  if (richBodies && normalizedLanguage === RICH_REPLY_LANG) {
    const body = richBody(codeText, richBodies)
    if (body !== undefined) return <RichReplySlot source={body} />
  }
  // A diagram once its fence is closed: always after the stream, and during
  // it only for fences marked complete.
  if (normalizedLanguage === STREAMING_MERMAID_LANGUAGE || (normalizedLanguage === 'mermaid' && !isStreaming)) {
    return <MermaidBlock source={codeText} />
  }
  return <HighlightedCode code={codeText} language={language} isStreaming={isStreaming} />
}

function MarkdownMathBlock(props: React.HTMLAttributes<HTMLElement> & { 'data-math'?: string }) {
  return <MathBlock math={props['data-math'] ?? ''} />
}

/** Up to this many characters, text is a name or a number rather than a phrase. */
const SHORT_TEXT = 24

function MarkdownCode({ children, ...props }: React.HTMLAttributes<HTMLElement>) {
  if (typeof children === 'string') {
    if (children.startsWith(MATH_INLINE_SENTINEL)) {
      return <MathSpan math={children.slice(MATH_INLINE_SENTINEL.length)} />
    }
    if (children.startsWith(MATH_BLOCK_SENTINEL)) {
      return <MathBlock math={children.slice(MATH_BLOCK_SENTINEL.length)} />
    }
    // A short name stays on one line: a break at the hyphen of `Retry-After` reads as two words.
    return <FileRefCode className={children.length <= SHORT_TEXT ? 'whitespace-nowrap' : undefined} {...props}>{children}</FileRefCode>
  }
  return <code {...props}>{children}</code>
}

/** A checklist's mark. The browser's own box, switched off, is a cold grey with no name to read out. */
function MarkdownTaskMark({ checked }: React.InputHTMLAttributes<HTMLInputElement>) {
  const label = checked ? 'Done' : 'Not done'
  return checked
    ? <Check size={16} role="img" aria-label={label} className="oa-task-mark" />
    : <Circle size={16} role="img" aria-label={label} className="oa-task-mark text-(--color-text-muted)" />
}

/** Cells wrap, so a table fits a phone; one with a sentence in it keeps enough width to read. */
const cellClass = (children: React.ReactNode) =>
  [children].flat().reduce<number>((length, part) => length + (typeof part === 'string' ? part.length : 0), 0) > SHORT_TEXT ? 'min-w-32' : undefined

function MarkdownTd({ children, ...props }: React.HTMLAttributes<HTMLTableCellElement>) {
  return <td className={cellClass(children)} {...props}>{renderCellWithBr(children)}</td>
}

function MarkdownTh({ children, ...props }: React.HTMLAttributes<HTMLTableCellElement>) {
  return <th {...props}>{renderCellWithBr(children)}</th>
}

function MarkdownImg({ src, alt, title }: React.ImgHTMLAttributes<HTMLImageElement>) {
  const sessionId = useContext(MarkdownSessionContext)
  const resolveMedia = useContext(MarkdownMediaContext)
  const raw = typeof src === 'string' ? src : undefined
  const workspace = useContext(FileRefContext)?.workspace
  const resolved = raw && resolveMedia && isRelativeMediaSrc(raw) ? resolveMedia(raw) : resolveImageSrc(raw, sessionId, workspace)
  return (
    <MarkdownImage
      // A new address starts over: one that failed must not keep the next
      // from loading (the workspace can arrive after the first render).
      key={resolved}
      rawSrc={raw}
      src={resolved}
      alt={alt ?? ''}
      title={typeof title === 'string' ? title : undefined}
      inTranscript={sessionId !== undefined}
    />
  )
}

function MarkdownProposedPlan({ children }: { children?: React.ReactNode }) {
  return <ProposedPlanCard>{children}</ProposedPlanCard>
}

// Raw HTML from a workspace Markdown file (``allowHtml``): the parser's HTML
// nodes arrive here as components (``safeHtmlMarkdownExtension``) and render
// as React elements from the allowlist, never as markup.
function useSafeHtmlOptions(): SafeHtmlOptions {
  const sessionId = useContext(MarkdownSessionContext)
  const resolveMedia = useContext(MarkdownMediaContext)
  return {
    resolveSrc: (src) => (resolveMedia ? resolveMedia(src) : resolveImageSrc(src, sessionId) ?? src),
    link: MarkdownLink as SafeHtmlOptions['link'],
    remoteImage: RemoteHtmlImage as SafeHtmlOptions['remoteImage'],
  }
}

function MarkdownHtml(props: { 'data-html'?: string }) {
  const options = useSafeHtmlOptions()
  return <>{renderSafeHtml(props['data-html'] ?? '', options)}</>
}

function MarkdownHtmlWrap(props: { 'data-open'?: string; 'data-tag'?: string; children?: React.ReactNode }) {
  const options = useSafeHtmlOptions()
  return <>{renderSafeWrapper(props['data-open'] ?? '', props['data-tag'] ?? 'span', props.children, options)}</>
}

function MarkdownDetails(props: { 'data-summary'?: string; 'data-open'?: string; children?: React.ReactNode }) {
  const options = useSafeHtmlOptions()
  const summary = props['data-summary'] ? renderSafeHtml(props['data-summary'], options) : 'Details'
  return (
    <details open={props['data-open'] === 'true'}>
      <summary>{summary}</summary>
      {props.children}
    </details>
  )
}

const MARKDOWN_COMPONENTS = {
  pre: MarkdownPre,
  'math-block': MarkdownMathBlock,
  code: MarkdownCode,
  input: MarkdownTaskMark,
  table: MarkdownTable,
  td: MarkdownTd,
  th: MarkdownTh,
  a: MarkdownLink,
  img: MarkdownImg,
  'proposed-plan': MarkdownProposedPlan,
  'oa-html': MarkdownHtml,
  'oa-html-inline': MarkdownHtml,
  'oa-html-wrap': MarkdownHtmlWrap,
  'oa-details': MarkdownDetails,
}

// Me: module-level constant so every ``MarkdownBlock`` instance shares one
// extension array identity across renders.
//
// ``streamingMarkdownExtension`` suppresses the empty trailing heading /
// blockquote / list item that a half-typed line produces, so a response does
// not flash a stray bullet or ``<h2>`` on its way in. It stays enabled after
// the stream closes: a genuinely empty trailing heading is not something an
// agent response ever means.
//
// ``frontmatter`` is off so a completed ``---`` later in a response cannot
// retroactively reinterpret its opening lines as metadata, and ``headingIds``
// is off because a streamed heading would otherwise change its own element id
// on every delta.
//
// The streaming extension only trims the document's *last* block, so settled
// chunks (see ``markdown-chunks.ts``) parse without it; only the live tail,
// which ends where the whole text ends, keeps it.
const _SETTLED_EXTENSIONS = [mathMarkdownExtension(), planMarkdownExtension(), autolinksExtension()]
const _EXTENSIONS = [streamingMarkdownExtension(), ..._SETTLED_EXTENSIONS]
// Workspace files only: HTML nodes become the safe components above.
const _HTML_EXTENSIONS = [..._SETTLED_EXTENSIONS, safeHtmlMarkdownExtension()]

/** Parses like `MarkdownBlock` renders; `live` for a stream's last chunk. */
export function parseMarkdownText(text: string, live: boolean) {
  return parseMarkdown(text, { extensions: live ? _EXTENSIONS : _SETTLED_EXTENSIONS, frontmatter: false, headingIds: false })
}

/** A link as its Markdown source: ``[text](href)``, or the bare URL (an autolink's label is a one-string array). */
function LinkAsText({ href, children }: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  const text = [children].flat().every((part) => typeof part === 'string') ? [children].flat().join('') : undefined
  if (!href || text === href) return <>{children}</>
  return (
    <>
      [{children}]({href})
    </>
  )
}

/** An image as its Markdown source, never fetched. */
function ImageAsText({ src, alt }: React.ImgHTMLAttributes<HTMLImageElement>) {
  return <>{`![${alt ?? ''}](${typeof src === 'string' ? src : ''})`}</>
}

const MARKDOWN_COMPONENTS_NO_LINKS: typeof MARKDOWN_COMPONENTS = {
  ...MARKDOWN_COMPONENTS,
  a: LinkAsText as typeof MarkdownLink,
  img: ImageAsText as typeof MarkdownImg,
}
