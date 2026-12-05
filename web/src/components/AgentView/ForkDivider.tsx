import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight } from 'lucide-react'

import type { ContentBlock } from '@/api/types'
import { sessionDetailQueryOptions } from '@/queries/session-detail'
import { forkedRowsLabel, splitForkedPrefix, type ForkedPrefix } from '@/utils/forked-session'
import { TranscriptDivider } from './TranscriptDivider'
import type { OpenSessionHandler } from './UserBubble'

/** The displayed blocks without a fork's copied prefix, and the prefix itself (memoized on the blocks). */
export function useForkSplit(blocks: ContentBlock[]) {
  return useMemo(() => splitForkedPrefix(blocks), [blocks])
}

/**
 * Where a forked session's copy of its sender's conversation was. The copied
 * rows at the top collapse into this one row: "Forked from <sender> ·
 * <n> messages", drawn like the other dividers since it marks something the
 * session did. The sender's name is its session title and opens that session;
 * a sender that is gone (or has no title) reads "its sender", with no link.
 */
export function ForkDivider({ fork, more = false, onOpenSession }: {
  fork: ForkedPrefix
  /** Older pages are not loaded yet, so more copied rows may be above. */
  more?: boolean
  onOpenSession?: OpenSessionHandler
}) {
  const sender = useQuery(sessionDetailQueryOptions(fork.senderSessionId))
  const title = sender.data?.title?.trim() || null
  const name = title ?? 'its sender'
  const count = forkedRowsLabel(fork.rows, more)
  // A sender that cannot be read (deleted) is not a link.
  const workspace = sender.data?.workspace ?? ''
  const open = sender.data && onOpenSession ? () => onOpenSession(fork.senderSessionId, workspace) : null

  const label = (
    <>
      Forked from{' '}
      {open ? (
        <button
          type="button"
          onClick={open}
          aria-label={`Open the session this was forked from: ${name}`}
          className="inline-flex min-w-0 max-w-full items-center gap-0.5 rounded-xs align-bottom font-medium text-(--color-text-2) transition-colors hover:text-(--color-text) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) pointer-coarse:min-h-9"
        >
          <span className="truncate">{name}</span>
          <ArrowUpRight size={12} aria-hidden="true" className="shrink-0" />
        </button>
      ) : (
        <span className="font-medium text-(--color-text-2)">{name}</span>
      )}{' '}
      · {count}
    </>
  )
  return <TranscriptDivider role="note" data-fork-divider="" className="my-4" label={label} />
}
