// size-ceiling: 951 — 18 components: move the element renderers into utils/markdown/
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

import { createContext, memo, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Markdown } from '@tanstack/markdown/react'
import { parseMarkdown } from '@tanstack/markdown'
import { streamingMarkdownExtension } from '@tanstack/markdown/extensions/streaming'
import { autolinksExtension } from '@tanstack/markdown/extensions/autolinks'
import { ImageOff, FileVideo } from 'lucide-react'
import { CopyButton } from '@/components/ui/copy-button'
import { resolveApiUrl } from '@/api/client'
import { apiUrl } from '@/api/base-url'
import { withTokenParam } from '@/api/auth'
import { cn } from '@/lib/utils'
import { useImageBox } from '@/lib/image-size'
import { lazySurface } from '@/lib/lazy-surface'
import { useImageReveal } from '@/hooks/useImageReveal'
import { ImageLightbox } from '@/components/ImageLightbox'
import { CodeBlock } from '@/components/CodeBlock'
import { FileRefCode, MarkdownLink } from '@/components/FileRefLink'
import { tokenizeCode } from '@/utils/code-highlight'
import { type SafeHtmlOptions, renderSafeHtml, renderSafeWrapper, safeHtmlMarkdownExtension } from '@/utils/readme-html'
import { isVideoSrc } from '@/utils/workspace'
import { isRemoteMediaSrc, useRemoteMediaAsked } from '@/utils/remote-media'
import { RemoteHtmlImage, RemoteMediaPlaceholder } from '@/components/media/RemoteMedia'
import { useSmoothStream } from '@/hooks/useSmoothStream'
import { createMarkdownChunker } from '@/utils/markdown-chunks'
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

// ── resolveImageSrc ───────────────────────────────────────────────────────────

/**
 * Extract the display filename from a markdown media ``src`` or raw markdown URL.
 *
 * Examples:
 * - "chart.png" -> "chart.png"
 * - "output/plots/density.png" -> "density.png"
 * - "http://example.com/demo.mp4?v=1#t=0" -> "demo.mp4"
 * - "my%20file.png" -> "my file.png"
 * - "data:image/png;base64,..." -> null
 * - "blob:..." -> null
 */
export function extractFileName(rawSrc?: string, resolvedSrc?: string): string | null {
  const target = rawSrc || resolvedSrc
  if (!target) return null
  if (target.startsWith('data:') || target.startsWith('blob:')) return null
  const pathOnly = target.split('?')[0].split('#')[0]
  if (!pathOnly) return null
  const cleaned = pathOnly.replace(/\/+$/, '')
  if (!cleaned) return null
  const lastSegment = cleaned.substring(cleaned.lastIndexOf('/') + 1)
  if (!lastSegment) return null
  try {
    return decodeURIComponent(lastSegment)
  } catch {
    return lastSegment
  }
}

/**
 * Rewrite a markdown media ``src`` for rendering.
 *
 * Used for both images and videos — videos reach this helper through the
 * same ``![alt](file.ext)`` markdown path as images, because browsers don't
 * natively embed ``<video>`` from markdown. The downstream renderer
 * (``MarkdownImage``) inspects the extension via ``isVideoSrc`` and swaps in
 * a ``<video controls>`` element when appropriate.
 *
 * Rules:
 * - Absolute URLs (http/https), data:, blob:, and protocol-relative (`//...`)
 *   pass through unchanged.
 * - Bare relative paths are resolved against the agent workspace via the
 *   backend media proxy: ``/api/agent/{sessionId}/media/{src}``.
 * - When no ``sessionId`` is available (e.g. standalone previews), the raw
 *   src is returned — the browser will show a broken image, which is the
 *   correct signal that the renderer lacks a session context.
 *
 * Exported for direct unit testing.
 */
export function resolveImageSrc(src: string | undefined, sessionId?: string): string | undefined {
  if (!src) return src
  // Absolute / external / inline — passthrough.
  if (/^(https?:)?\/\//i.test(src)) return src
  if (src.startsWith('data:') || src.startsWith('blob:')) return src
  // Already points at our API — passthrough (avoid double-prefixing).
  if (src.startsWith('/api/')) return resolveApiUrl(src)
  // Bare path but no session to anchor against — passthrough (broken image).
  if (!sessionId) return src
  // Strip any leading ``./`` and any leading ``/`` to keep the proxy URL clean.
  const cleaned = src.replace(/^\.\//, '').replace(/^\/+/, '')
  return withTokenParam(apiUrl(`/agent/${encodeURIComponent(sessionId)}/media/${cleaned}`))
}

/** A bare path that ``resolveImageSrc`` would anchor to a workspace. */
function isRelativeMediaSrc(src: string): boolean {
  return !/^(https?:)?\/\//i.test(src) && !/^(data|blob):/i.test(src) && !src.startsWith('/api/')
}

// ── MarkdownVideo ─────────────────────────────────────────────────────────────

/** Inline video inside markdown prose.
 *
 * Rendered when ``resolveImageSrc`` points at a workspace file with a video
 * extension (``.mp4`` / ``.webm`` / ``.mov`` / ``.m4v``). Uses the native
 * HTML5 video player with controls; no click-to-enlarge (controls already
 * expose fullscreen). On permanent load failure, shows a compact
 * placeholder with the alt text so paragraph flow isn't broken — same UX
 * as the broken-image fallback.
 *
 * **Why ``React.memo``**: during SSE streaming, the parent ``MarkdownBlock``
 * re-renders on every content chunk. Without memo-ing by ``src``, React
 * reconciliation recreates the ``<video>`` element enough to re-trigger
 * buffering/decoding each render, which the browser (plus our own
 * ``onError`` fallback swap) amplifies into a visible flicker loop. Image
 * elements don't suffer from this because the browser caches the decoded
 * bitmap; video elements restart their media element state machine when
 * attributes change.
 *
 * **Why the ``onError`` guard**: media elements fire transient ``error``
 * events during normal loading (e.g. source resolution races, network
 * hiccups) that resolve on their own. Unconditionally flipping to the
 * fallback creates a render cycle where the next render remounts the
 * video, fires another transient error, swaps back, and so on. We only
 * treat an error as permanent once the element's ``networkState`` has
 * settled on ``NETWORK_NO_SOURCE`` — the actual terminal "this URL
 * won't load" signal.
 */
const MarkdownVideo = memo(function MarkdownVideo({
  src,
  alt,
  title,
  rawSrc,
}: {
  src: string
  alt: string
  title?: string
  rawSrc?: string
}) {
  const [errored, setErrored] = useState(false)
  const box = useImageBox(src)
  const fileName = extractFileName(rawSrc, src)

  if (errored) {
    return (
      <span className="my-2 inline-block max-w-full">
        <span
          className="inline-flex items-center gap-2 rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-3 py-2 text-xs text-(--color-text-muted)"
          title={alt || 'Video unavailable'}
        >
          <FileVideo size={14} />
          {alt || 'Video unavailable'}
        </span>
        {fileName && (
          <span className="mt-1 block text-center text-xs text-(--color-text-muted) break-all">
            {fileName}
          </span>
        )}
      </span>
    )
  }

  return (
    <span className="my-2 inline-block max-w-full">
      <video
        src={src}
        title={title ?? alt}
        controls
        preload="metadata"
        playsInline
        width={box.width}
        height={box.height}
        style={box.style}
        onLoadedMetadata={box.onLoadedMetadata}
        onError={(e) => {
          // Only treat as terminal when the element reports NO_SOURCE.
          // Transient errors during buffering/codec negotiation are otherwise
          // ignored to avoid a flicker loop with the fallback placeholder.
          const el = e.currentTarget
          if (el.networkState === el.NETWORK_NO_SOURCE) {
            setErrored(true)
          }
        }}
        className="block h-auto max-h-[80vh] max-w-full rounded-control border border-(--color-border-subtle) bg-black"
      >
        {/* Fallback text for environments without <video> support (rare). */}
        {alt || 'Video content'}
      </video>
      {fileName && (
        <span className="mt-1 block text-center text-xs text-(--color-text-muted) break-all">
          {fileName}
        </span>
      )}
    </span>
  )
})

// ── MarkdownImage ─────────────────────────────────────────────────────────────

/** Inline image (or video) inside markdown prose.
 *
 * Clicks open the shared ``ImageLightbox`` for a full-screen preview —
 * identical UX to user-uploaded ``ImageAttachment`` thumbnails.  On load
 * failure, renders a compact broken-image placeholder instead of leaving
 * a blank alt-text gap that breaks paragraph flow.
 *
 * When ``src`` ends in a known video extension, delegates to ``MarkdownVideo``
 * so a generated clip embedded as ``![prompt](clip.mp4)`` gets an inline
 * HTML5 player without a new markdown syntax.
 */
function MarkdownImage({
  src,
  alt,
  title,
  rawSrc,
}: {
  src: string | undefined
  alt: string
  title?: string
  rawSrc?: string
}) {
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [errored, setErrored] = useState(false)
  // Media from another site loads only when the person asks (see
  // `utils/remote-media`).
  const [remoteAsked, askForRemote] = useRemoteMediaAsked(src ?? '')
  const box = useImageBox(src)
  // A remembered size already holds the box, so the image fades into it;
  // a first load shows its own placeholder until the pixels land instead.
  const [fades] = useState(() => !box.pending)
  const { ref: revealRef, reveal, revealProps } = useImageReveal(src)
  const fileName = extractFileName(rawSrc, src)
  const inTranscript = useContext(MarkdownSessionContext) !== undefined

  if (!src || errored) {
    return (
      <span className="my-2 inline-block max-w-full">
        <span
          className="inline-flex items-center gap-2 rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-3 py-2 text-xs text-(--color-text-muted)"
          title={alt || 'Image unavailable'}
        >
          <ImageOff size={14} />
          {alt || 'Image unavailable'}
        </span>
        {fileName && (
          <span className="mt-1 block text-center text-xs text-(--color-text-muted) break-all">
            {fileName}
          </span>
        )}
      </span>
    )
  }

  // Media from another site loads only when the person asks; the video
  // placeholder leads to the same player.
  if (isRemoteMediaSrc(src) && !remoteAsked) {
    return <RemoteMediaPlaceholder kind={isVideoSrc(src) ? 'video' : 'image'} src={src} alt={alt} onLoad={askForRemote} />
  }

  // Videos travel through the same ``![alt](path)`` markdown as images but
  // render as <video> — extension-based routing keeps the markdown authoring
  // contract identical for image and video tools.
  if (isVideoSrc(src)) {
    return <MarkdownVideo src={src} alt={alt} title={title} rawSrc={rawSrc} />
  }

  return (
    <span className="my-2 inline-block max-w-full">
      <button
        type="button"
        onClick={() => setLightboxOpen(true)}
        className="block"
        aria-label={alt ? `Open image preview: ${alt}` : 'Open image preview'}
      >
        <img
          ref={fades ? revealRef : undefined}
          src={src}
          alt={alt}
          title={title}
          // The transcript draws only the turns near the screen, so an image
          // in one is due: lazy, WebKit starts it as it comes into view and
          // it grows there. A document (no session) still waits.
          loading={inTranscript ? 'eager' : 'lazy'}
          decoding="async"
          width={box.width}
          height={box.height}
          // A remembered size reserves the exact box ``max-w-full`` /
          // ``max-h-[80vh]`` would give the loaded image; a first load holds
          // a placeholder instead of collapsing to 0px.
          style={box.style}
          data-pending={box.pending ? '' : undefined}
          data-revealed={fades ? revealProps['data-revealed'] : undefined}
          onLoad={(e) => {
            box.onLoad(e)
            if (fades) reveal(e)
          }}
          onError={() => setErrored(true)}
          className={cn(
            'h-auto max-h-[80vh] max-w-full cursor-zoom-in object-contain rounded-control border border-(--color-border-subtle) transition-opacity hover:opacity-90',
            fades && revealProps.className,
            box.pending && 'min-h-32 min-w-48 bg-(--bg-key)',
          )}
        />
      </button>
      {fileName && (
        <span className="mt-1 block text-center text-xs text-(--color-text-muted) break-all">
          {fileName}
        </span>
      )}
      <ImageLightbox
        src={src}
        alt={alt}
        isOpen={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
      />
    </span>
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

  // While the table runs past the wrap's right edge, ``data-clipped-end``
  // lets the CSS fade that edge (index.css). An attribute, not state: a
  // scroll never re-renders the table.
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const sync = () => {
      wrap.toggleAttribute('data-clipped-end', wrap.scrollWidth - wrap.scrollLeft - wrap.clientWidth > 1)
    }
    sync()
    wrap.addEventListener('scroll', sync, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    observer?.observe(wrap)
    if (tableRef.current) observer?.observe(tableRef.current)
    return () => {
      wrap.removeEventListener('scroll', sync)
      observer?.disconnect()
    }
  }, [])

  return (
    <div className="oa-table-container group/table relative">
      {/* Hidden at rest; hovering this table or focusing the button reveals
          it. Touch has no hover, so it always shows there. The named group
          keeps a hovered ancestor `group` (a message row) from revealing it. */}
      <div className="absolute top-1 right-1 z-10 opacity-0 transition-opacity duration-(--motion-fast) group-hover/table:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
        {/* On the wash: it floats over the table's cells. */}
        <CopyButton label="Copy table" text={() => (tableRef.current ? tableToMarkdown(tableRef.current) : '')} className="bg-(--bg-key)" />
      </div>
      <div ref={wrapRef} className="oa-table-wrap">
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
 * images open a full-screen lightbox on click.
 *
 * While ``isStreaming``, the text is eased in with ``useSmoothStream`` so a
 * chunky stream reads as steady typing.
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
}: {
  content: string
  sessionId?: string
  isStreaming?: boolean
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

  // Me: fixNestedFences is pure; memoize so we don't re-walk the whole
  // string on scroll-triggered parent re-renders either.
  const fixedContent = useMemo(
    () => {
      const fixed = fixNestedFences(normalizeProposedPlanTags(displayContent))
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

function MarkdownCode({ children, ...props }: React.HTMLAttributes<HTMLElement>) {
  if (typeof children === 'string') {
    if (children.startsWith(MATH_INLINE_SENTINEL)) {
      return <MathSpan math={children.slice(MATH_INLINE_SENTINEL.length)} />
    }
    if (children.startsWith(MATH_BLOCK_SENTINEL)) {
      return <MathBlock math={children.slice(MATH_BLOCK_SENTINEL.length)} />
    }
    return <FileRefCode {...props}>{children}</FileRefCode>
  }
  return <code {...props}>{children}</code>
}

function MarkdownTd({ children, ...props }: React.HTMLAttributes<HTMLTableCellElement>) {
  return <td {...props}>{renderCellWithBr(children)}</td>
}

function MarkdownTh({ children, ...props }: React.HTMLAttributes<HTMLTableCellElement>) {
  return <th {...props}>{renderCellWithBr(children)}</th>
}

function MarkdownImg({ src, alt, title }: React.ImgHTMLAttributes<HTMLImageElement>) {
  const sessionId = useContext(MarkdownSessionContext)
  const resolveMedia = useContext(MarkdownMediaContext)
  const raw = typeof src === 'string' ? src : undefined
  const resolved = raw && resolveMedia && isRelativeMediaSrc(raw) ? resolveMedia(raw) : resolveImageSrc(raw, sessionId)
  return (
    <MarkdownImage
      rawSrc={raw}
      src={resolved}
      alt={alt ?? ''}
      title={typeof title === 'string' ? title : undefined}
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
