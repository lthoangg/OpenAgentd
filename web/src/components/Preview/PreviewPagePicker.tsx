/**
 * What the Preview tab shows when its page cannot be: nothing answers at the
 * address, or the page could not be opened. It says why, then lists pages to
 * open instead, in the address field's order (the chat's pages, recent ones,
 * the workspace's HTML pages), so the tab is never a dead end. With none
 * to offer, a server that is down can be handed to the agent to start (a
 * phone has no terminal of its own to start one in).
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listWorkspacePages, recentPreviewUrls } from '@/api/preview'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
import { queryKeys } from '@/queries/keys'
import { cn } from '@/lib/utils'
import { chatMentionedPages } from './preview-mentions'
import { addressSuggestions } from './preview-suggestions'

/** Whether an address (with or without its scheme) is on ``host``. */
function onHost(address: string, host: string): boolean {
  const bare = address.replace(/^[a-z]+:\/\//i, '')
  return bare === host || bare.startsWith(`${host}/`)
}

/** Rows offered; the address field lists the rest. */
const MAX_ROWS = 6

export function PreviewPagePicker({ workspace, current, title, body, onPick, onAskAgent, downHost = null }: {
  workspace: string
  /** The address the tab tried, which is not offered again. */
  current: string
  title: string
  body: string
  /** A row was chosen: the address field's value for it. */
  onPick: (address: string) => void
  /** The server that is down (`host:port`): its other pages are down too, so none is offered. */
  downHost?: string | null
  /** Puts a request to start the server in the composer. */
  onAskAgent?: () => void
}) {
  const pages = useQuery({
    queryKey: queryKeys.coding.pages(workspace),
    queryFn: ({ signal }) => listWorkspacePages(workspace, signal),
    staleTime: 5_000,
  })
  const pageData = pages.data
  const rows = useMemo(
    () => addressSuggestions({
      mentioned: chatMentionedPages(workspace),
      recent: recentPreviewUrls(workspace),
      pages: pageData?.pages.map((p) => p.path) ?? [],
      query: '',
      current,
    }).filter((row) => !downHost || !onHost(row.value, downHost)).slice(0, MAX_ROWS),
    [workspace, current, pageData, downHost],
  )

  return (
    <div className="absolute inset-0 scroll-y bg-(--bg-sidebar)">
      <EmptyState
        title={title}
        body={body}
        action={(
          <>
            {rows.length === 0 && onAskAgent && pageData && (
              <Button type="button" variant="secondary" onClick={onAskAgent}>Ask the agent to start it</Button>
            )}
            {rows.length > 0 && (
              <nav aria-label="Pages to open" className="w-full text-left">
                <p className="px-2 pb-1 text-meta text-(--color-text-muted)">Open a page instead</p>
                <ul className="rounded-control border border-(--color-border-subtle) bg-(--bg-card) p-1">
                  {rows.map((row) => (
                    <li key={`${row.group}:${row.value}`}>
                      <button type="button" title={row.title} aria-label={`Open ${row.title}`} onClick={() => onPick(row.value)} className={cn(MENU_ITEM_CLASS, 'w-full pointer-coarse:min-h-9')}>
                        <span className="max-w-full shrink-0 truncate">{row.label}</span>
                        {row.folder && (
                          <span dir="rtl" className="min-w-0 shrink-[100] truncate text-left text-(--color-text-muted)">
                            <bdi>{row.folder}</bdi>
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            )}
          </>
        )}
      />
    </div>
  )
}
