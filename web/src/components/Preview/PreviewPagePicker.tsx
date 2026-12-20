/**
 * What the Preview tab shows when its page cannot be: nothing answers at the
 * address, or the page could not be opened. It says why, then lists pages to
 * open instead, in the address field's order (the chat's pages, recent ones,
 * the workspace's HTML pages), so the tab is never a dead end.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listWorkspacePages, recentPreviewUrls } from '@/api/preview'
import { EmptyState } from '@/components/ui/empty-state'
import { MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
import { queryKeys } from '@/queries/keys'
import { cn } from '@/lib/utils'
import { chatMentionedPages } from './preview-mentions'
import { addressSuggestions } from './preview-suggestions'

/** Rows offered; the address field lists the rest. */
const MAX_ROWS = 6

export function PreviewPagePicker({ workspace, current, title, body, onPick }: {
  workspace: string
  /** The address the tab tried, which is not offered again. */
  current: string
  title: string
  body: string
  /** A row was chosen: the address field's value for it. */
  onPick: (address: string) => void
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
    }).slice(0, MAX_ROWS),
    [workspace, current, pageData],
  )

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 scroll-y bg-(--bg-sidebar) p-4">
      <EmptyState fill={false} title={title} body={body} />
      {rows.length > 0 && (
        <nav aria-label="Pages to open" className="w-full max-w-sm">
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
    </div>
  )
}
