/**
 * The click-to-load placeholder for media a reply points at another site
 * (the gate itself lives in ``utils/remote-media``). The UI stays here:
 * ``utils`` may not import from ``components`` beyond what main already
 * had (scripts/layers.toml), so the pure rules are in utils and the
 * drawn pieces are components.
 */
import { FileHeadphone, FileVideo, ImageOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { MediaKind } from '@/utils/media-src'
import { remoteMediaHost, useRemoteMediaAsked } from '@/utils/remote-media'

const KINDS = {
  image: { noun: 'Image', load: 'Load image', Icon: ImageOff },
  video: { noun: 'Video', load: 'Load video', Icon: FileVideo },
  audio: { noun: 'Audio', load: 'Load audio', Icon: FileHeadphone },
}

/** The placeholder: what the item is, from where, and the one way to load it. */
export function RemoteMediaPlaceholder({ kind, src, alt, onLoad }: {
  kind: MediaKind
  src: string
  alt?: string
  onLoad: () => void
}) {
  const host = remoteMediaHost(src)
  const { noun, load, Icon } = KINDS[kind]
  return (
    <span className="my-2 inline-block max-w-full">
      <span
        className="inline-flex items-center gap-2 rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-3 py-2 text-xs text-(--color-text-muted)"
        title={alt || undefined}
      >
        <Icon size={14} />
        <span className="min-w-0 break-all">{`${noun} from ${host ?? 'another site'}${alt ? `: ${alt}` : ''}`}</span>
        <Button type="button" size="xs" variant="secondary" onClick={onLoad}>
          {load}
        </Button>
      </span>
    </span>
  )
}

/**
 * An `<img>` from the README allowlist whose src is another site: the
 * same click-to-load gate, drawn as the plain image once loaded.
 */
export function RemoteHtmlImage({ src, alt, width, height }: { src: string; alt?: string; width?: string; height?: string }) {
  const [asked, ask] = useRemoteMediaAsked(src)
  if (!asked) return <RemoteMediaPlaceholder kind="image" src={src} alt={alt} onLoad={ask} />
  return <img src={src} alt={alt ?? ''} loading="lazy" width={width} height={height} className="inline max-w-full h-auto" />
}
