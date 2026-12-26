/** Images, videos and audio inside Markdown prose (``utils/markdown``). */
import { memo, useState } from 'react'
import { FileHeadphone, FileVideo, ImageOff, type LucideIcon } from 'lucide-react'
import { ImageLightbox } from '@/components/ImageLightbox'
import { RemoteMediaPlaceholder } from '@/components/media/RemoteMedia'
import { useImageReveal } from '@/hooks/useImageReveal'
import { useImageBox } from '@/lib/image-size'
import { cn } from '@/lib/utils'
import { extractFileName, mediaKind } from '@/utils/media-src'
import { isRemoteMediaSrc, useRemoteMediaAsked } from '@/utils/remote-media'

function FileCaption({ name }: { name: string | null }) {
  if (!name) return null
  return <span className="mt-1 block text-center text-xs text-(--color-text-muted) break-all">{name}</span>
}

/** Stands where media that cannot load would be, so the text around it holds. */
function MediaUnavailable({ icon: Icon, label, fileName }: { icon: LucideIcon; label: string; fileName: string | null }) {
  return (
    <span className="my-2 inline-block max-w-full">
      <span
        className="inline-flex items-center gap-2 rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-3 py-2 text-xs text-(--color-text-muted)"
        title={label}
      >
        <Icon size={14} />
        {label}
      </span>
      <FileCaption name={fileName} />
    </span>
  )
}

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
    return <MediaUnavailable icon={FileVideo} label={alt || 'Video unavailable'} fileName={fileName} />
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
      <FileCaption name={fileName} />
    </span>
  )
})

/**
 * Inline audio inside markdown prose: its title, the native player and the
 * file name. Memoized, and quiet about passing errors, for the reasons
 * ``MarkdownVideo`` gives.
 */
const MarkdownAudio = memo(function MarkdownAudio({ src, alt, title, rawSrc }: {
  src: string
  alt: string
  title?: string
  rawSrc?: string
}) {
  const [errored, setErrored] = useState(false)
  const fileName = extractFileName(rawSrc, src)

  if (errored) return <MediaUnavailable icon={FileHeadphone} label={alt || 'Audio unavailable'} fileName={fileName} />

  return (
    <span className="my-2 block max-w-sm">
      {alt && <span className="mb-1 block break-words">{alt}</span>}
      <audio
        src={src}
        title={title}
        aria-label={alt || fileName || 'Audio'}
        controls
        preload="metadata"
        onError={(e) => {
          const el = e.currentTarget
          if (el.networkState === el.NETWORK_NO_SOURCE) setErrored(true)
        }}
        className="block w-full"
      />
      <FileCaption name={fileName} />
    </span>
  )
})

/** Inline image (or video, or audio) inside markdown prose.
 *
 * Clicks open the shared ``ImageLightbox`` for a full-screen preview —
 * identical UX to user-uploaded ``ImageAttachment`` thumbnails.  On load
 * failure, renders a compact broken-image placeholder instead of leaving
 * a blank alt-text gap that breaks paragraph flow.
 *
 * A video or audio extension draws ``MarkdownVideo`` or ``MarkdownAudio``
 * instead, so ``![prompt](clip.mp4)`` gets a player without a new syntax.
 */
export function MarkdownImage({
  src,
  alt,
  title,
  rawSrc,
  inTranscript,
}: {
  src: string | undefined
  alt: string
  title?: string
  rawSrc?: string
  /** Drawn in a chat (it has a session), not in a document. */
  inTranscript: boolean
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

  if (!src || errored) {
    return <MediaUnavailable icon={ImageOff} label={alt || 'Image unavailable'} fileName={fileName} />
  }

  const kind = mediaKind(src)
  // Media from another site loads only when the person asks.
  if (isRemoteMediaSrc(src) && !remoteAsked) {
    return <RemoteMediaPlaceholder kind={kind} src={src} alt={alt} onLoad={askForRemote} />
  }

  if (kind === 'video') return <MarkdownVideo src={src} alt={alt} title={title} rawSrc={rawSrc} />
  if (kind === 'audio') return <MarkdownAudio src={src} alt={alt} title={title} rawSrc={rawSrc} />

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
      <FileCaption name={fileName} />
      <ImageLightbox
        src={src}
        alt={alt}
        isOpen={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
      />
    </span>
  )
}
