import { useMemo } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { FileRefContext, type FileRefOpener } from '@/components/FileRefLink'
import { buttonVariants } from '@/components/ui/button'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { MENU_ITEM_DANGER } from '@/components/ui/menu/menu-styles'
import { cn } from '@/lib/utils'
import type { BtwExchange } from '@/queries/useSideQuestionsQuery'
import { MarkdownBlock } from '@/utils/markdown'

/** One side question and its answer (also the dock tab's rows). */
export function ExchangeView({ exchange, sessionId, workspace }: { exchange: BtwExchange; sessionId: string; workspace: string | null }) {
  // The workspace places media named by full path; file names stay text here.
  const files = useMemo<FileRefOpener | null>(() => (workspace ? { workspace, canOpen: () => false, open: () => {} } : null), [workspace])
  const streaming = exchange.status === 'streaming'
  return (
    <div className="flex flex-col gap-1.5">
      <p className="whitespace-pre-wrap break-words text-(--color-text-muted)">{exchange.question}</p>
      {exchange.answer ? (
        <FileRefContext.Provider value={files}>
          <MarkdownBlock content={exchange.answer} sessionId={sessionId} isStreaming={streaming && exchange.live} />
        </FileRefContext.Provider>
      ) : streaming ? (
        <p role="status"><span className="oa-shimmer">Thinking…</span></p>
      ) : null}
      {exchange.status === 'error' && (
        <p role="alert" className="text-(--color-error)">{exchange.error || 'The side question failed.'}</p>
      )}
      {exchange.status === 'stopped' && <p className="text-(--color-text-muted)">Stopped.</p>}
    </div>
  )
}

/** The words both side-question surfaces use (the panel over the composer and the canvas tab), so they cannot drift. */
export const SIDE_QUESTIONS_COPY = {
  title: 'Side questions',
  note: 'Not added to the chat',
  emptyTitle: 'No side questions yet',
  emptyBody: 'Type /btw and a question to ask one without adding it to the chat.',
  /** "…": it opens a confirmation. */
  clearLabel: 'Delete side questions…',
  confirmTitle: 'Delete all side questions?',
  confirmBody: "Every side question and answer of this session is deleted. They were never part of the chat, and this can't be undone.",
  confirmLabel: 'Delete side questions',
} as const

/**
 * The side questions' ⋯ menu, last before Close on both surfaces. Delete
 * lives here, never as a bare icon in the header (DESIGN.md → Rulebook 8).
 */
export function SideQuestionsMenu({ count, onDelete, size = 'icon-dense' }: {
  count: number
  onDelete: () => void
  /** `icon-xs` in the panel's 24px header row. */
  size?: 'icon-dense' | 'icon-xs'
}) {
  return (
    <Dropdown
      trigger={<MoreHorizontal size={14} aria-hidden="true" />}
      aria-label="More side question actions"
      align="end"
      dense
      className={cn(buttonVariants({ variant: 'quiet', size }), '[&>svg]:hidden')}
      panelClassName="w-52"
    >
      <DropdownItem className={`${MENU_ITEM_DANGER} text-(--color-error)`} disabled={count === 0} onSelect={onDelete}>
        {SIDE_QUESTIONS_COPY.clearLabel}
      </DropdownItem>
    </Dropdown>
  )
}
