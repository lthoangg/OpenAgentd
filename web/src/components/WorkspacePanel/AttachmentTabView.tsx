/**
 * An attachment tab: a file sent with a message, shown from its upload URL.
 * Uploads live in the session folder, not the workspace, so this reads the
 * file by URL instead of going through the workspace file preview.
 */
import { useState } from 'react'
import { Download, ExternalLink } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { FileLightboxGeneric, triggerDownload, type FileLightboxItem } from '../FileLightbox'
import { PdfDocumentViewer } from '../PdfDocumentViewer'
import { LoadError } from '@/components/ui/load-error'
import { DockLinesSkeleton } from './DockSkeleton'
import { useFileText } from '../viewers/useFileText'
import { handleViewerScrollKey } from '../viewers/viewerScrollKeys'

function ImageView({ item }: { item: FileLightboxItem }) {
  const [error, setError] = useState(false)
  // Bumped by Retry so the browser requests the image again.
  const [attempt, setAttempt] = useState(0)
  if (error) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoadError message="Couldn't load the image." onRetry={() => { setError(false); setAttempt((n) => n + 1) }} className="m-3" />
      </div>
    )
  }
  return (
    <div
      className="flex h-full items-center justify-center overflow-auto p-4"
      tabIndex={-1}
      data-scroll-view=""
      onKeyDown={handleViewerScrollKey}
    >
      <img key={attempt} src={item.src} alt={item.name} decoding="async" onError={() => setError(true)} className="max-h-full max-w-full rounded-control object-contain" />
    </div>
  )
}

function TextView({ item }: { item: FileLightboxItem }) {
  // The text came with the attachment, or is read from its address (``useFileText``).
  const { fileContents, retry } = useFileText({
    url: item.textContent !== undefined || !item.src ? null : item.src,
    initialText: item.textContent ?? null,
  })
  // A data: URL can be the whole file; its name and size identify it well enough.
  const scrollRef = useScrollMemory<HTMLPreElement>(`attachment:${item.name}:${item.src.startsWith('data:') ? item.src.length : item.src}`)
  if (fileContents.kind === 'failed') return <LoadError message="Couldn't load the file." onRetry={retry} className="m-3" />
  // Until the file arrives: lines where its text will be.
  if (fileContents.kind === 'loading') return <DockLinesSkeleton label="Loading attachment" lines={6} className="p-4" />
  return (
    <pre
      ref={scrollRef}
      className="selectable-text h-full overflow-x-hidden overflow-y-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-(--color-text) [overflow-wrap:anywhere]"
      tabIndex={-1}
      data-scroll-view=""
      onKeyDown={handleViewerScrollKey}
    >
      {fileContents.text}
    </pre>
  )
}

function AttachmentBody({ item }: { item: FileLightboxItem }) {
  switch (item.type) {
    case 'image':
      return <ImageView item={item} />
    case 'video':
      return (
        <div className="flex h-full items-center justify-center p-4">
          <video src={item.src} controls playsInline className="max-h-full max-w-full rounded-control" />
        </div>
      )
    case 'audio':
      return (
        <div className="flex h-full items-center justify-center p-4">
          <audio src={item.src} controls className="w-full max-w-sm" />
        </div>
      )
    case 'pdf':
      return <PdfDocumentViewer src={item.src} className="h-full w-full" />
    case 'text':
      return <TextView item={item} />
    default:
      return (
        <div className="flex h-full items-center justify-center p-4">
          <FileLightboxGeneric item={item} />
        </div>
      )
  }
}

/** One 32px toolbar (name, actions) over the attachment, like a file tab. */
export function AttachmentTabView({ item }: { item: FileLightboxItem }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <CanvasToolbar
        title={item.name}
        mono
        actions={
          <>
            {/* A link, as in the lightbox, so the shell's link handling applies. */}
            <Tooltip>
              <TooltipTrigger
                render={
                  <a href={item.src} target="_blank" rel="noopener noreferrer" aria-label="Open in new tab" className={buttonVariants({ variant: 'quiet', size: 'icon-dense' })}>
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                }
              />
              <TooltipContent side="bottom">Open in new tab</TooltipContent>
            </Tooltip>
            <IconButton label="Download file" onClick={() => void triggerDownload(item)}>
              <Download size={14} aria-hidden="true" />
            </IconButton>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <AttachmentBody key={item.src} item={item} />
      </div>
    </div>
  )
}
