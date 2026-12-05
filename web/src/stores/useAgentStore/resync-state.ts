/**
 * The stream resync (``web/src/AGENTS.md`` → State machines): a reload of the
 * session plus a reattach of its feed, run when the feed went quiet or a
 * question card never arrived.
 *
 * ``idle`` | ``resyncing``: at most one resync is in flight, so a second
 * request while one runs is refused (``isResyncing``) instead of starting a
 * second reload. ``question`` is the grace timer ``expectQuestion`` started
 * for a global "needs input" whose card has not come: held here so the next
 * request, a resync (which fetches the card anyway) or a teardown can cancel
 * it. The timer is an effect the caller runs; the state only holds its handle.
 */
import { defineMachine } from '@/utils/machine'
import type { AgentStore } from './types'

export interface QuestionWatch {
  questionId: string
  timer: ReturnType<typeof setTimeout>
}

export type StreamResync =
  | { kind: 'idle'; question: QuestionWatch | null }
  | { kind: 'resyncing'; sessionId: string; question: QuestionWatch | null }

export type ResyncEvent =
  /** A reload and reattach starts for this session. */
  | { type: 'resync_start'; sessionId: string }
  /** The reload and reattach for this session ended (done, failed or stale). */
  | { type: 'resync_end'; sessionId: string }
  /** ``expectQuestion``: wait for this question's card, on this timer. */
  | { type: 'expect_question'; watch: QuestionWatch }
  /** The wait ended: the timer fired, or the card was fetched by a resync. */
  | { type: 'question_done' }
  /** A switch to another session: no resync is in flight and no question is awaited. */
  | { type: 'reset' }

export const RESYNC_IDLE: StreamResync = { kind: 'idle', question: null }

export const resyncMachine = defineMachine<StreamResync, ResyncEvent>('stream resync', {
  idle: {
    resync_start: (s, e) => ({ kind: 'resyncing', sessionId: e.sessionId, question: s.question }),
    // The end of a resync that a reset already dropped.
    resync_end: (s) => s,
    expect_question: (_s, e) => ({ kind: 'idle', question: e.watch }),
    question_done: (s) => (s.question ? RESYNC_IDLE : s),
    reset: () => RESYNC_IDLE,
  },
  resyncing: {
    // Another session's resync supersedes this one: its end becomes a no-op below.
    resync_start: (s, e) => ({ kind: 'resyncing', sessionId: e.sessionId, question: s.question }),
    resync_end: (s, e) => (e.sessionId === s.sessionId ? { kind: 'idle', question: s.question } : s),
    expect_question: (s, e) => ({ ...s, question: e.watch }),
    question_done: (s) => (s.question ? { ...s, question: null } : s),
    reset: () => RESYNC_IDLE,
  },
})

/** A resync for this session is already in flight. */
export function isResyncing(state: Pick<AgentStore, 'streamResync'>, sessionId: string): boolean {
  const resync = state.streamResync
  return resync.kind === 'resyncing' && resync.sessionId === sessionId
}

export function applyResync(draft: Pick<AgentStore, 'streamResync'>, event: ResyncEvent): void {
  draft.streamResync = resyncMachine.transition(draft.streamResync, event)
}
