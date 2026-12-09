import { Loader2 } from 'lucide-react'
import type { SessionResponse } from '@/api/types'
import { IconSwap } from '@/components/ui/swap'
import { sessionActivity } from '@/lib/active-sessions'

export type SessionStatus = 'needs_input' | 'running' | 'unread' | 'failed' | 'idle'

/**
 * Waiting on you outranks running, which outranks unread. A session waiting
 * on work it started (a background command, a delegate) is running: its
 * own turn ended, its work did not (``sessionActivity``).
 * ``failed`` is an unread session whose last turn ended in an error; the
 * caller says so, since the session payload does not.
 */
export function sessionStatus(session: SessionResponse, unread: boolean, failed = false): SessionStatus {
  const activity = sessionActivity(session)
  if (activity === 'needs_input') return 'needs_input'
  if (activity === 'working' || activity === 'waiting') return 'running'
  if (!unread) return 'idle'
  return failed ? 'failed' : 'unread'
}

const DEFAULT_LABELS: Record<Exclude<SessionStatus, 'idle'>, string> = {
  needs_input: 'Session needs your input',
  running: 'Session running',
  unread: 'Unread session',
  failed: 'Session failed',
}

/**
 * The state in words (DESIGN.md → One name per thing), for surfaces without
 * the mark (the ⌘L switcher) and for a row's tooltip. Sidebar rows show the
 * mark alone; its label carries the state for assistive tech.
 */
const STATE_WORDS: Record<Exclude<SessionStatus, 'idle'>, string> = {
  needs_input: 'Needs you',
  running: 'Running',
  unread: 'Done',
  failed: 'Failed',
}

/** The word for a state; ``null`` for an idle session, which shows its age instead. */
export function sessionStateWord(status: SessionStatus): string | null {
  return status === 'idle' ? null : STATE_WORDS[status]
}

/**
 * One fixed slot per row, so titles stay aligned whatever the state. Rows
 * carry a spinner while a chat runs and the accent dot once a turn ended
 * while you were elsewhere, failed or not; a waiting chat sits in Needs you,
 * so its row draws nothing here (its label still says so). A new state
 * replaces the old mark the SF Symbols way (``IconSwap``).
 */
export function SessionStatusMark({ status, label }: { status: SessionStatus; label?: string }) {
  const idle = status === 'idle'
  return (
    <span
      role={idle ? undefined : 'img'}
      aria-label={idle ? undefined : label ?? DEFAULT_LABELS[status]}
      aria-hidden={idle || undefined}
      className="flex size-3 shrink-0 items-center justify-center"
    >
      <IconSwap swapKey={status}>
        {status === 'running' && <Loader2 size={12} className="animate-spin text-(--color-text-2)" aria-hidden="true" />}
        {(status === 'unread' || status === 'failed') && <span className="size-1.5 rounded-full bg-(--color-accent)" aria-hidden="true" />}
      </IconSwap>
    </span>
  )
}
