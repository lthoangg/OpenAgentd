/**
 * Workspace file previews for the review dock: picks the preview for a file's
 * kind (text, image, video, audio, PDF, binary) and draws the media ones. Text
 * and diffs live in ``viewers/``. The dock's file tab (``FilePreviewSubPanel``)
 * owns the surrounding toolbar.
 */
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { FileLightbox } from './LazyFileLightbox'
import { Check, Copy, Loader2 } from 'lucide-react'
import { codingWorkspaceFileUrl, readCodingWorkspaceFileText } from '@/api/client'
import { downloadWorkspaceFile } from '@/lib/files/workspace-download'
import { cn } from '@/lib/utils'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { useImageReveal } from '@/hooks/useImageReveal'
import { formatBytes } from '@/utils/format'
import { TEXT_FILE_EXTENSIONS as TEXT_EXTENSIONS } from '@/utils/file-extensions'
import { IconButton } from '@/components/ui/icon-button'
import { IconSwap } from '@/components/ui/swap'
import { useToastStore } from '@/stores/useToastStore'
import { isVideoSrc } from '@/utils/media-src'
import { PdfThumbnail } from './PdfThumbnail'
import { DeletedFilePreview } from './viewers/DeletedFilePreview'
import { extOf, isMarkdownFile, isTableFile, MAX_GUESSED_TEXT_BYTES, MAX_TEXT_PREVIEW_BYTES } from './viewers/file-kind'
import type { FileView } from './viewers/file-kind'
import type { DocumentComments } from './viewers/TextPreview'
import { lazySurface } from '@/lib/lazy-surface'
import type { WorkspaceFileInfo } from '@/api/types'

// Text loads with the first text file opened: it brings the virtualizer.
const TextPreview = lazySurface(() => import('./viewers/TextPreview'), 'TextPreview')

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'])

type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'binary'

function kindOf(file: WorkspaceFileInfo): FileKind {
  const ext = extOf(file.name)
  if (IMAGE_EXTENSIONS.has(ext) || file.mime.startsWith('image/')) return 'image'
  // Known source extensions win over the reported MIME: `.ts` maps to
  // `video/mp2t` (MPEG transport stream) in every stdlib MIME table, which
  // otherwise routes TypeScript files into the <video> branch below.
  if (TEXT_EXTENSIONS.has(ext)) return 'text'
  if (file.mime.startsWith('video/') || isVideoSrc(file.name)) return 'video'
  if (file.mime.startsWith('audio/')) return 'audio'
  // Must be checked before the generic small-file text fallback below —
  // otherwise any small PDF falls through to the
  // text branch and TextPreview renders its raw (binary) bytes as text.
  if (file.mime === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (!ext || TEXT_EXTENSIONS.has(ext) || file.mime.startsWith('text/') || file.mime === 'application/json') return 'text'
  if (file.size <= MAX_GUESSED_TEXT_BYTES) return 'text'
  return 'binary'
}

/**
 * Copy a file's contents from the file tab's toolbar. The text is read when
 * pressed, so it is busy until it arrives; like every Copy, it turns into a
 * ✓, says "Copied", and says so in a toast when it cannot copy.
 */
/** A file's contents to the clipboard, read for it: one read at a time, none for a file too large. */
export function useCopyFile(workspace: string, file: WorkspaceFileInfo, copy: (text: string) => Promise<boolean>) {
  const tooLarge = file.size > MAX_TEXT_PREVIEW_BYTES
  // Reading the file is the press's one request: busy while it runs.
  const read = useMutation({
    mutationFn: async () => {
      const text = await readCodingWorkspaceFileText(workspace, file.path)
      return copy(text)
    },
    onSettled: (ok) => {
      if (!ok) useToastStore.getState().push({ tone: 'error', title: "Couldn't copy the file", description: 'Download it or open it instead.' })
    },
  })
  const busy = read.isPending
  return { busy, tooLarge, run: () => { if (!busy && !tooLarge) read.mutate() } }
}

export function CopyFileButton({ workspace, file }: { workspace: string; file: WorkspaceFileInfo }) {
  const { copied, copy } = useCopyFeedback()
  const { busy, tooLarge, run } = useCopyFile(workspace, file, copy)

  return (
    <>
      <IconButton
        label="Copy file contents"
        disabled={busy || tooLarge}
        disabledReason={tooLarge ? 'Too large to copy' : undefined}
        onClick={run}
      >
        <IconSwap swapKey={copied ? 'copied' : busy ? 'busy' : 'copy'}>
          {copied ? <Check className="text-(--accent-green-text)" aria-hidden="true" /> : busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </IconSwap>
      </IconButton>
      <span aria-live="polite" className="sr-only">{copied ? 'Copied' : ''}</span>
    </>
  )
}

function ImagePreview({ workspace, file }: { workspace: string; file: WorkspaceFileInfo }) {
  const [open, setOpen] = useState(false)
  if (file.deleted) return <DeletedFilePreview />
  const url = codingWorkspaceFileUrl(workspace, file.path)
  return <ImagePreviewBody file={file} url={url} open={open} setOpen={setOpen} />
}

function ImagePreviewBody({ file, url, open, setOpen }: { file: WorkspaceFileInfo; url: string; open: boolean; setOpen: (open: boolean) => void }) {
  const { ref: revealRef, reveal, revealProps } = useImageReveal(url)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-full min-h-0 w-full items-center justify-center overflow-auto overscroll-contain touch-pan-y bg-(--bg-page) p-4"
        aria-label={`Open ${file.name} preview in lightbox`}
      >
        <img
          ref={revealRef}
          src={url}
          alt={file.name}
          decoding="async"
          data-revealed={revealProps['data-revealed']}
          onLoad={reveal}
          onError={reveal}
          className={cn(revealProps.className, 'block max-h-full max-w-full rounded-control border border-(--color-border-subtle) object-contain')}
        />
      </button>
      <FileLightbox
        items={[{ type: 'image', src: url, name: file.name }]}
        isOpen={open}
        onClose={() => setOpen(false)}
        labelMode="image"
      />
    </>
  )
}

/**
 * Inline player for video files. No lightbox: the native controls already
 * handle play/seek/fullscreen, and a click-to-open wrapper would hijack them.
 * ``key`` resets playback when the tab switches to another file.
 */
function VideoPreview({ workspace, file }: { workspace: string; file: WorkspaceFileInfo }) {
  if (file.deleted) return <DeletedFilePreview />
  const url = codingWorkspaceFileUrl(workspace, file.path)
  return (
    <div className="flex h-full min-h-0 w-full items-center justify-center overflow-auto overscroll-contain touch-pan-y bg-(--bg-page) p-4">
      <video
        key={url}
        src={url}
        controls
        preload="metadata"
        playsInline
        className="block max-h-full max-w-full rounded-control border border-(--color-border-subtle) bg-black object-contain"
      />
    </div>
  )
}

function PdfPreview({ workspace, file }: { workspace: string; file: WorkspaceFileInfo }) {
  const [open, setOpen] = useState(false)
  if (file.deleted) return <DeletedFilePreview />
  const url = codingWorkspaceFileUrl(workspace, file.path)

  // The panel shows the PDF like an image — a static render of page 1.
  // The full interactive multi-page viewer lives in the lightbox (opened on
  // click), which is also where mobile gets its "open in new tab" fallback.
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-full min-h-0 w-full items-center justify-center overflow-auto overscroll-contain touch-pan-y bg-(--bg-page) p-4"
        aria-label={`Open ${file.name} preview in lightbox`}
      >
        <PdfThumbnail
          src={url}
          className="flex h-full w-full items-center justify-center"
          canvasClassName="max-h-full max-w-full rounded-control border border-(--color-border-subtle) object-contain"
        />
      </button>
      <FileLightbox
        items={[{ type: 'pdf', src: url, name: file.name }]}
        isOpen={open}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

/**
 * Inline player for audio files. Like video (and unlike image) there is no lightbox:
 * the native controls already are the full viewer, and wrapping them in a
 * click-to-open button would swallow play/seek clicks. ``key`` resets
 * playback when the tab switches to another file.
 */
function AudioPreview({ workspace, file }: { workspace: string; file: WorkspaceFileInfo }) {
  if (file.deleted) return <DeletedFilePreview />
  const url = codingWorkspaceFileUrl(workspace, file.path)
  return (
    <EmptyState
      title={file.name}
      body={`${file.mime}, ${formatBytes(file.size)}`}
      action={<audio key={url} src={url} controls preload="metadata" className="w-full max-w-md" />}
    />
  )
}

function BinaryPreview({ workspace, file }: { workspace: string; file: WorkspaceFileInfo }) {
  if (file.deleted) return <DeletedFilePreview />
  const url = codingWorkspaceFileUrl(workspace, file.path)
  return (
    <EmptyState
      title="No inline preview for this file type"
      body={`${file.mime}, ${formatBytes(file.size)}`}
      action={
        <div className="flex items-center gap-2">
          <a href={url} target="_blank" rel="noopener noreferrer" data-slot="button" className={buttonVariants({ variant: 'primary' })}>
            Open in new tab
          </a>
          <Button type="button" onClick={() => void downloadWorkspaceFile(workspace, file)}>
            Download
          </Button>
        </div>
      }
    />
  )
}

export function FilePreviewContent({
  workspace,
  file,
  onAddComment,
  view,
  findRequest,
  documentComments,
}: {
  workspace: string
  file: WorkspaceFileInfo
  onAddComment?: (path: string, startLine: number, endLine: number) => void
  /** For markdown and table files; others always show source. */
  view?: FileView
  /** Bumped to open Find in file (a toolbar button). */
  findRequest?: number
  documentComments?: DocumentComments
}) {
  const kind = kindOf(file)

  return kind === 'image' ? <ImagePreview workspace={workspace} file={file} />
    : kind === 'video' ? <VideoPreview workspace={workspace} file={file} />
    : kind === 'audio' ? <AudioPreview workspace={workspace} file={file} />
    : kind === 'pdf' ? <PdfPreview workspace={workspace} file={file} />
    : kind === 'text' ? (
      <TextPreview
        key={file.path}
        workspace={workspace}
        file={file}
        onAddComment={onAddComment}
        view={isMarkdownFile(file) || isTableFile(file) ? view : 'source'}
        findRequest={findRequest}
        documentComments={documentComments}
      />
    )
      : <BinaryPreview workspace={workspace} file={file} />
}

/** Copy-to-clipboard only makes sense for a text preview of a live file. */
export function canCopyFileContents(file: WorkspaceFileInfo): boolean {
  return kindOf(file) === 'text' && file.deleted !== true
}
