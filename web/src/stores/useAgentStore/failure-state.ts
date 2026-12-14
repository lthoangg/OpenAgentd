/**
 * What went wrong, per lifecycle (``web/src/AGENTS.md`` → State machines).
 *
 * The store used to keep one ``error``: the stream's first failure won it,
 * and an accepted send cleared it, so an unrelated send hid a stream
 * failure. Now each lifecycle that can fail has its own slot, and a slot is
 * a machine: ``clear`` → ``failed`` (carrying the error) → ``clear``.
 *
 * - ``send``: a message that did not go out (``outgoing-state.ts``).
 * - ``queue``: taking a queued message back (``queued-message-state.ts``).
 * - ``stream``: the turn or its feed failed (an ``error`` or ``agent_status``
 *   frame, the link giving up).
 * - ``run``: a Stop or a compaction that was refused.
 * - ``revert``: an undo, redo or prompt edit (``revert-state.ts``).
 * - ``load``: opening a session or reading the agent roster.
 *
 * A slot is cleared only by its own lifecycle (a retry starting, a load that
 * succeeded) or by the session being left, never by another one. A slot that
 * already shows a failure with the same message keeps it, so the two frames
 * the server sends for one failure raise one toast, while a different failure
 * replaces it (it is not hidden behind the first). The toast is the
 * subscriber in ``index.ts``, which watches every slot.
 */
import { defineMachine } from '@/utils/machine'
import type { AgentError, AgentStore } from './types'

export const FAILURE_SOURCES = ['send', 'queue', 'stream', 'run', 'revert', 'load'] as const
export type FailureSource = (typeof FAILURE_SOURCES)[number]

export type FailureValue = AgentError | string

export type Failure =
  | { kind: 'clear' }
  | { kind: 'failed'; error: FailureValue }

export type FailureEvent =
  | { type: 'fail'; error: FailureValue }
  /** Its lifecycle started again or succeeded, or the session was left. */
  | { type: 'clear' }

const CLEAR: Failure = { kind: 'clear' }
const toClear = (): Failure => CLEAR

const PROVIDER_WORDS = ['provider', 'rate limit', 'quota', '429', 'invalid api key', 'authentication', 'anthropic', 'openai']

/**
 * True when a failure is the model provider's: the transcript shows it, and
 * no toast repeats it. The one rule for both; the server's category and code
 * win, the words in the text are the fallback.
 */
export function isProviderFailure(title: string | undefined, message: string, code?: string, category?: AgentError['category']): boolean {
  if (category === 'provider') return true
  if (code?.startsWith('provider_') || code === 'agent_not_configured') return true
  const text = `${title ?? ''} ${message}`.toLowerCase()
  return PROVIDER_WORDS.some((word) => text.includes(word))
}

const messageOf = (error: FailureValue): string => (typeof error === 'string' ? error : error.message)

export const failureMachine = defineMachine<Failure, FailureEvent>('failure', {
  clear: {
    fail: (_s, e) => ({ kind: 'failed', error: e.error }),
    // Nothing shown: nothing to clear.
    clear: (s) => s,
  },
  failed: {
    // The server reports one failure in two frames: the second is not a new one.
    fail: (s, e) => (messageOf(s.error) === messageOf(e.error) ? s : { kind: 'failed', error: e.error }),
    clear: toClear,
  },
})

export type Failures = Record<FailureSource, Failure>

/** Every slot clear: a store seed. */
export const NO_FAILURES: Failures = {
  send: CLEAR,
  queue: CLEAR,
  stream: CLEAR,
  run: CLEAR,
  revert: CLEAR,
  load: CLEAR,
}

/** The failure a slot shows, or ``null``. */
export function failureOf(state: Pick<AgentStore, 'failureSlots'>, source: FailureSource): FailureValue | null {
  const slot = state.failureSlots[source]
  return slot.kind === 'failed' ? slot.error : null
}

export function applyFailure(draft: Pick<AgentStore, 'failureSlots'>, source: FailureSource, event: FailureEvent): void {
  draft.failureSlots[source] = failureMachine.transition(draft.failureSlots[source], event)
}

/** A switch to another session, or a new draft: no slot keeps a failure. */
export function clearFailures(draft: Pick<AgentStore, 'failureSlots'>): void {
  draft.failureSlots = NO_FAILURES
}

/** A store seed with one slot failed. */
export function failuresWith(source: FailureSource, error: FailureValue): Failures {
  return { ...NO_FAILURES, [source]: { kind: 'failed', error } }
}
