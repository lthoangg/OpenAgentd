/**
 * The click-to-load placeholder for media a reply points at another site
 * (the gate itself lives in ``utils/remote-media``). The UI stays here:
 * ``utils`` may not import from ``components`` beyond what main already
 * had (scripts/layers.toml), so the pure rules are in utils and the
 * drawn pieces are components.
 */
import { useState } from 'react'
import { FileVideo, ImageOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { remoteMediaHost } from '@/utils/remote-media'

/** The placeholder: what the item is, from where, and the one way to load it. */
export function RemoteMediaPlaceholder({ kind, src, alt, onLoaded }: {
  kind: 'image' | 'video'
  src: string
  alt?: string
  onLoaded: () => void
}) {
  const host = remoteMediaHost(src)
  const noun = kind === 'video' ? 'Video' : 'Image'
  return (
    <span className="my-2 inline-block max-w-full">
      <span
        className="inline-flex items-center gap-2 rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-3 py-2 text-xs text-(--color-text-muted)"
        title={alt || undefined}
      >
        {kind === 'video' ? <FileVideo size={14} /> : <ImageOff size={14} />}
        <span className="min-w-0 break-all">{`${noun} from ${host ?? 'another site'}${alt ? `: ${alt}` : ''}`}</span>
        <Button type="button" size="xs" variant="secondary" onClick={onLoaded}>
          {kind === 'video' ? 'Load video' : 'Load image'}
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
  const [loaded, setLoaded] = useState(false)
  if (!loaded) return <RemoteMediaPlaceholder kind="image" src={src} alt={alt} onLoaded={() => setLoaded(true)} />
  return <img src={src} alt={alt ?? ''} loading="lazy" width={width} height={height} className="inline max-w-full h-auto" />
}
