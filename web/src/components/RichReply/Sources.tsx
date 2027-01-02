/** Local disclosure only: don't fetch metadata or open a link on expand. */
import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { openExternalUrl } from '@/lib/open-external'
import { isSafeSourceUrl, type SourceEntry } from './parse'

/** A row that opens: the same height and chevron in every list here. Its text meets the column's edge, so hover darkens the chevron, not a wash. */
export const ROW = 'flex w-full min-h-10 cursor-pointer list-none items-center gap-3 rounded-control py-2 text-left pointer-fine:hover:[&_svg]:text-(--color-text) phone:min-h-(--phone-row) [&::-webkit-details-marker]:hidden'
/** ``.oa-prose`` gives a list bullets and an indent; these lists are rows. */
export const LIST = 'm-0! list-none! border-t border-(--color-border-subtle) p-0!'
export const LIST_ITEM = 'border-b border-(--color-border-subtle) p-0! [overflow-wrap:anywhere]'
export const CHEVRON = 'size-3 shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast) ease-(--ease-out)'

/** The one way a source opens: an explicit click, through the app's external-link path. */
export function SourceAnchor({ url, className = '', children }: { url: string; className?: string; children: ReactNode }) {
  if (!isSafeSourceUrl(url)) return <span>{children}</span>
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={`relative touch-hit inline-flex items-center ${className}`}
      onClick={(event) => { event.preventDefault(); void openExternalUrl(url) }}>
      {children}
    </a>
  )
}

function Host({ url }: { url: string }) {
  if (!isSafeSourceUrl(url)) return null
  return <bdi className="ml-auto shrink-0 text-meta text-(--color-text-muted)">{new URL(url).hostname}</bdi>
}

export function Sources({ sources }: { sources: SourceEntry[] }) {
  return (
    <ul className={LIST}>
      {sources.map(({ title, url, excerpt }, i) => (
        <li key={url + i} className={LIST_ITEM}>
          {excerpt ? (
            <details className="group">
              <summary className={`${ROW} text-xs`}>
                <bdi className="min-w-0">{title}</bdi>
                <Host url={url} />
                <ChevronRight size={12} aria-hidden="true" className={`${CHEVRON} group-open:rotate-90`} />
              </summary>
              <blockquote className="mt-1 mb-2 text-xs">{excerpt}</blockquote>
              <p className="mb-3 text-xs"><SourceAnchor url={url}>{title}</SourceAnchor></p>
            </details>
          ) : (
            <div className="flex min-h-10 items-center gap-3 py-2 text-xs phone:min-h-(--phone-row)">
              <SourceAnchor url={url} className="min-w-0"><bdi>{title}</bdi></SourceAnchor>
              <Host url={url} />
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

/** The sources behind a comparison or a chart: one line until asked for. */
export function SourcesFold({ sources }: { sources: SourceEntry[] }) {
  const [open, setOpen] = useState(false)
  if (sources.length === 0) return null
  return (
    <div className="mt-1">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="relative touch-hit inline-flex h-8 items-center gap-2 rounded-control text-xs text-(--color-text-muted) hover:text-(--color-text)">
        {sources.length === 1 ? '1 source' : `${sources.length} sources`}
        <ChevronRight size={12} aria-hidden="true" className={`${CHEVRON} ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && <Sources sources={sources} />}
    </div>
  )
}
