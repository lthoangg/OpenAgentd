/**
 * HandledByStrip — the line above the composer of a session another session
 * started: that session handed it the work and waits for its answer, so
 * whatever the user sends steers that work. Two sources say who:
 *
 *  - `sent_from`, for a session another workspace's agent started: it names
 *    the sender's workspace and session, and opens it there;
 *  - `parent_session_id`, for any delegated session (the same workspace
 *    included): it names the parent by its title and opens it.
 *
 * The user may chat in the session either way; this only says who is
 * driving it and is the way back.
 */
import { useQuery } from '@tanstack/react-query'
import { Bot } from 'lucide-react'

import type { SessionSentFrom } from '@/api/types'
import { sessionDetailQueryOptions } from '@/queries/session-detail'
import { workspaceLabel } from '@/utils/workspace'

interface HandledByStripProps {
  sentFrom: SessionSentFrom | null
  /** The delegating session; used when `sentFrom` is absent. */
  parentSessionId?: string | null
  onOpenSession: (sessionId: string, workspace: string) => void
  /** Opens the parent session; the strip shows no button without it. */
  onOpenParent?: () => void
}

const STRIP_CLASS = 'flex min-w-0 items-center gap-1.5 px-1 pb-1.5 text-xs text-(--color-text-muted)'
const LINK_CLASS = 'touch-hit relative font-mono font-semibold text-(--color-text) underline-offset-2 hover:underline focus-visible:underline'

function ParentStrip({ parentSessionId, onOpenParent }: { parentSessionId: string; onOpenParent?: () => void }) {
  // The parent's title; usually already cached (the sidebar list, or the
  // session the user just came from).
  const parent = useQuery(sessionDetailQueryOptions(parentSessionId)).data
  const title = parent?.title?.trim() || null
  const label = title ?? 'the session that started it'
  return (
    <div role="status" data-handled-by={parentSessionId} className={STRIP_CLASS}>
      <Bot size={13} aria-hidden="true" className="shrink-0" />
      {/* The title gives way, not "Started by": a button does not truncate inside a truncating span. */}
      <span className="shrink-0">Started by</span>{' '}
      {onOpenParent ? (
        <button
          type="button"
          onClick={onOpenParent}
          aria-label={title ? `Open the session that started this: ${title}` : 'Open the session that started this'}
          title={title ?? undefined}
          className={`${LINK_CLASS} min-w-0 truncate`}
        >
          {label}
        </button>
      ) : (
        <span className="min-w-0 truncate font-semibold text-(--color-text)">{label}</span>
      )}
    </div>
  )
}

export function HandledByStrip({ sentFrom, parentSessionId = null, onOpenSession, onOpenParent }: HandledByStripProps) {
  if (!sentFrom) {
    return parentSessionId ? <ParentStrip parentSessionId={parentSessionId} onOpenParent={onOpenParent} /> : null
  }
  const name = workspaceLabel(sentFrom.workspace)
  return (
    <div role="status" data-handled-by={sentFrom.session_id} className={STRIP_CLASS}>
      <Bot size={13} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate">
        Handled by the agent in{' '}
        <button
          type="button"
          onClick={() => onOpenSession(sentFrom.session_id, sentFrom.workspace)}
          aria-label={`Open the session handling this, in ${name}`}
          title={sentFrom.title ? `"${sentFrom.title}" in ${sentFrom.workspace}` : sentFrom.workspace}
          className={LINK_CLASS}
        >
          {name}
        </button>
        {sentFrom.title ? <span> · {sentFrom.title}</span> : null}
      </span>
    </div>
  )
}
