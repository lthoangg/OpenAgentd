/**
 * What the Preview tab shows when its page cannot be: nothing answers at the
 * address, or the page could not be opened. It says why, offers to have the
 * agent start a server that is down (a phone has no terminal of its own to
 * start one in), and lists other addresses to open, in the address field's
 * order, so the tab is never a dead end.
 */
import { useMemo } from 'react'
import { recentPreviewUrls } from '@/api/preview'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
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
  const rows = useMemo(
    () => addressSuggestions({
      mentioned: chatMentionedPages(workspace),
      recent: recentPreviewUrls(workspace),
      query: '',
      current,
    }).filter((row) => !downHost || !onHost(row.value, downHost)).slice(0, MAX_ROWS),
    [workspace, current, downHost],
  )

  return (
    <div className="absolute inset-0 scroll-y bg-(--bg-sidebar)">
      <EmptyState
        title={title}
        body={body}
        action={(
          <>
            {onAskAgent && (
              <Button type="button" variant="secondary" onClick={onAskAgent}>Ask the agent to start it</Button>
            )}
            {rows.length > 0 && (
              <nav aria-label="Pages to open" className="w-full text-left">
                <p className="px-2 pb-1 text-meta text-(--color-text-muted)">Open a page instead</p>
                <ul className="rounded-control border border-(--color-border-subtle) bg-(--bg-card) p-1">
                  {rows.map((row) => (
                    <li key={`${row.group}:${row.value}`}>
                      <button type="button" title={row.label} aria-label={`Open ${row.label}`} onClick={() => onPick(row.value)} className={cn(MENU_ITEM_CLASS, 'w-full pointer-coarse:min-h-9')}>
                        <span className="truncate">{row.label}</span>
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
