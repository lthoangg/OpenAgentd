/** Local disclosure only: don't fetch metadata or open a link on expand. */
import type { ReactNode } from 'react'
import { openExternalUrl } from '@/lib/open-external'
import { isSafeSourceUrl, type SourceEntry } from './parse'

/** The one way a source opens: an explicit click, through the app's external-link path. */
export function SourceAnchor({ url, children }: { url: string; children: ReactNode }) {
  if (!isSafeSourceUrl(url)) return <span>{children}</span>
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center max-md:min-h-11"
      onClick={(event) => { event.preventDefault(); void openExternalUrl(url) }}>
      {children}
    </a>
  )
}

export function Sources({ sources }: { sources: SourceEntry[] }) {
  return (
    <ul className="m-0 list-none border-t border-(--color-border-subtle) p-0">
      {sources.map(({ title, url, excerpt }, i) => (
        <li key={url + i} className="border-b border-(--color-border-subtle) [overflow-wrap:anywhere]">
          <details>
            <summary className="flex min-h-8 cursor-pointer items-center gap-2 py-1 text-xs text-(--color-text-muted) max-md:min-h-11">
              <span>{i + 1}. <bdi>{title}</bdi>{isSafeSourceUrl(url) && <> · <bdi>{new URL(url).hostname}</bdi></>}</span>
            </summary>
            {excerpt && <blockquote className="my-1 border-l border-(--color-border-subtle) pl-3 text-xs text-(--color-text-muted)">{excerpt}</blockquote>}
            {isSafeSourceUrl(url) && <SourceAnchor url={url}>{title}</SourceAnchor>}
          </details>
        </li>
      ))}
    </ul>
  )
}
