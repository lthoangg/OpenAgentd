/**
 * Clickable file references in the transcript: code spans, relative links,
 * and tool output that name a workspace file open it in the review dock, at
 * the line or range when one is given.
 *
 * The opener comes from context, so surfaces with no workspace to open into
 * (settings, memory, other panes) render the same text unlinked.
 */
import { createContext, Fragment, useContext, useMemo, type AnchorHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react'

import { findFileRefs, parseFileHref, parseFileRef, type FileRef } from '@/utils/file-refs'
import { isLoopbackHost, type PreviewTarget } from '@/api/preview'
import { openExternalUrl } from '@/lib/open-external'
import { Copy, ExternalLink } from 'lucide-react'
import { useChatMenu } from './ChatContextMenu'
import { copyText } from '@/lib/copy-text'
import type { FileLightboxItem } from './FileLightbox'
import type { ChangedFileStatus } from './WorkspacePanel/diff-helpers'

export interface FileRefOpener {
  /** The open workspace's root; rows use it to check a file is listed. */
  workspace?: string
  /** False for references outside the open workspace; those stay text. */
  canOpen: (ref: FileRef) => boolean
  open: (ref: FileRef) => void
  openDiff?: (ref: FileRef & { status?: ChangedFileStatus }) => void
  /** Opens local web links in Preview; absent when Preview is unavailable. */
  openPreview?: (target: PreviewTarget) => void
  /** Shows a sent message's attachment in the dock; absent, it opens in the lightbox. */
  openAttachment?: (item: FileLightboxItem) => void
}

export const FileRefContext = createContext<FileRefOpener | null>(null)

// Dotted and inheriting its colour: a reference reads as part of the text
// until hovered, since output can hold dozens of them.
const REF_CLASS = 'cursor-pointer rounded-xs underline decoration-dotted decoration-(--color-text-muted) underline-offset-2 hover:text-(--color-text) hover:decoration-solid'

function refTitle(ref: FileRef): string {
  if (!ref.line) return `Open ${ref.path}`
  return ref.endLine ? `Open ${ref.path} at lines ${ref.line}-${ref.endLine}` : `Open ${ref.path} at line ${ref.line}`
}

/**
 * A button that opens ``fileRef``; its text stays its accessible name. It is
 * a ``span`` with the button role, not a ``<button>``: a button lays out as an
 * inline-block, so a long path wrapping inside one became a centred box on
 * lines of its own instead of flowing with the text around it.
 */
export function FileRefButton({ fileRef, opener, className, children }: {
  fileRef: FileRef
  opener: FileRefOpener
  className?: string
  children: ReactNode
}) {
  return (
    <span
      role="button"
      tabIndex={0}
      data-file-ref=""
      title={refTitle(fileRef)}
      onClick={() => opener.open(fileRef)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        opener.open(fileRef)
      }}
      className={className ? `${REF_CLASS} ${className}` : REF_CLASS}
    >
      {children}
    </span>
  )
}

// Documents read as prose, so a span naming one shows as a link, not code.
const DOCUMENT_EXTENSION = /\.(md|mdx|markdown|html?)$/i

/** Markdown ``code``: a span that is only a file reference opens the file. */
export function FileRefCode({ children, ...props }: HTMLAttributes<HTMLElement> & { children: string }) {
  const opener = useContext(FileRefContext)
  const fileRef = parseFileRef(children)
  // A whole document (no line) reads as a link; inside a link or where it
  // cannot open, as plain text.
  if (fileRef && !fileRef.line && DOCUMENT_EXTENSION.test(fileRef.path)) {
    return opener?.canOpen(fileRef) ? <MarkdownLink href={fileRef.path}>{children}</MarkdownLink> : <>{children}</>
  }
  if (!opener || !fileRef || !opener.canOpen(fileRef)) return <code {...props}>{children}</code>
  return (
    <code {...props}>
      <FileRefButton fileRef={fileRef} opener={opener}>{children}</FileRefButton>
    </code>
  )
}

function localWebUrl(href: string): boolean {
  try {
    const url = new URL(href)
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHost(url.hostname)
  } catch {
    return false
  }
}

/** Markdown ``a``: workspace files and local web URLs open in the dock. */
export function MarkdownLink({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const opener = useContext(FileRefContext)
  const fileRef = opener && typeof props.href === 'string' ? parseFileHref(props.href) : null
  const href = typeof props.href === 'string' ? props.href : ''
  const opensFile = Boolean(opener && fileRef && opener.canOpen(fileRef))
  const openInDock = opensFile && opener && fileRef
    ? () => opener.open(fileRef)
    : opener?.openPreview && localWebUrl(href)
      ? () => opener.openPreview?.({ kind: 'url', url: href })
      : null
  const chatMenu = useChatMenu(`Actions for link ${href}`, () => href
    ? [
        { label: 'Open link', icon: ExternalLink, run: () => (openInDock ? openInDock() : void openExternalUrl(href)) },
        { label: 'Copy link', icon: Copy, run: () => { void copyText(href) } },
      ]
    : [])
  // The link is the control; a file-named code span inside it stays text.
  const content = <FileRefContext.Provider value={null}>{children}</FileRefContext.Provider>
  if (!openInDock) {
    return (
      <a {...props} target="_blank" rel="noopener noreferrer" onContextMenu={chatMenu.onContextMenu} onKeyDown={chatMenu.onKeyDown}>
        {content}
        {chatMenu.menu}
      </a>
    )
  }
  return (
    <a
      {...props}
      title={props.title ?? (opensFile && fileRef ? refTitle(fileRef) : 'Open in the Preview tab')}
      onClick={(event) => {
        event.preventDefault()
        openInDock()
      }}
      onContextMenu={chatMenu.onContextMenu}
      onKeyDown={chatMenu.onKeyDown}
    >
      {content}
      {chatMenu.menu}
    </a>
  )
}

/**
 * Text (tool output) with its file references linked. ``renderText`` draws
 * the text between links (``start`` is its offset in ``text``); links keep
 * their own look.
 */
export function LinkifiedText({ text, renderText }: { text: string; renderText?: (piece: string, start: number) => ReactNode }) {
  const opener = useContext(FileRefContext)
  const parts = useMemo(() => {
    if (!opener) return null
    // A line that is wholly a file name (a glob entry) links whole.
    const whole = parseFileRef(text)
    if (whole) return opener.canOpen(whole) ? [{ text, start: 0, ref: whole }] : null
    const out: Array<{ text: string; start: number; ref?: FileRef }> = []
    let cursor = 0
    for (const { start, end, ref } of findFileRefs(text)) {
      if (!opener.canOpen(ref)) continue
      if (start > cursor) out.push({ text: text.slice(cursor, start), start: cursor })
      out.push({ text: text.slice(start, end), start, ref })
      cursor = end
    }
    if (out.length === 0) return null
    if (cursor < text.length) out.push({ text: text.slice(cursor), start: cursor })
    return out
  }, [opener, text])

  if (!opener || !parts) return <>{renderText ? renderText(text, 0) : text}</>
  return (
    <>
      {parts.map((part, index) => (part.ref
        ? <FileRefButton key={index} fileRef={part.ref} opener={opener}>{part.text}</FileRefButton>
        : renderText ? <Fragment key={index}>{renderText(part.text, part.start)}</Fragment> : part.text))}
    </>
  )
}
