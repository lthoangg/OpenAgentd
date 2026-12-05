/**
 * Taking a queued message back (``web/src/AGENTS.md`` → State machines): one
 * machine per queued message id, from the click to the server's word.
 *
 * ``queued`` → ``cancelling`` (a cancel request is out) → ``cancelled`` (the
 * server dropped it) or ``sent`` (the agent read it first, whether the server
 * said so or the stream spliced it into the transcript). ``sent`` wins over a
 * later ``cancelled``: once the message is in the transcript it cannot also be
 * handed back.
 *
 * ``queuedCancels`` holds only the ids with a cancel out (an id with no
 * entry is ``queued``). The caller that started the cancel reads the verdict
 * when its request ends and forgets the entry (``forgetQueuedMessage``); a
 * switch to another session drops them all. A second remove while one is out
 * is refused (``can``), so the chip's Edit and Remove, a Stop's call-off and
 * a retry cannot cancel the same message twice. The cancel request itself is
 * an effect the caller runs after the move.
 */
import { defineMachine } from '@/utils/machine'
import type { AgentStore } from './types'

export type QueuedMessage =
  | { kind: 'queued' }
  | { kind: 'cancelling' }
  | { kind: 'cancelled' }
  | { kind: 'sent' }

export type QueuedMessageEvent =
  /** A remove or edit started. */
  | { type: 'cancel' }
  /** The message was dropped without a request (no session holds it yet). */
  | { type: 'discard' }
  /** The server cancelled it. */
  | { type: 'cancelled' }
  /** The agent read it: the server said so, or the stream spliced it in. */
  | { type: 'read' }
  /** The cancel request failed; the message stays queued. */
  | { type: 'cancel_failed' }

export const QUEUED: QueuedMessage = { kind: 'queued' }
const CANCELLING: QueuedMessage = { kind: 'cancelling' }
const CANCELLED: QueuedMessage = { kind: 'cancelled' }
const SENT: QueuedMessage = { kind: 'sent' }

export const queuedMessageMachine = defineMachine<QueuedMessage, QueuedMessageEvent>('queued message', {
  queued: {
    cancel: () => CANCELLING,
    discard: () => CANCELLED,
    read: () => SENT,
  },
  cancelling: {
    cancelled: () => CANCELLED,
    read: () => SENT,
    cancel_failed: () => QUEUED,
  },
  cancelled: {
    // The stream spliced a message the server had already cancelled: it is gone.
    read: (s) => s,
  },
  sent: {
    // The cancel reply (or its failure) after the message was read: the transcript has it.
    cancelled: (s) => s,
    cancel_failed: (s) => s,
    read: (s) => s,
  },
})

/** No message has left ``queued``. */
export const NO_QUEUED_CHANGES: Record<string, QueuedMessage> = {}

export function queuedMessageOf(state: Pick<AgentStore, 'queuedCancels'>, id: string): QueuedMessage {
  return state.queuedCancels[id] ?? QUEUED
}

/** A cancel for ``id`` is out: Edit and Remove wait. */
export function isCancelling(state: Pick<AgentStore, 'queuedCancels'>, id: string): boolean {
  return queuedMessageOf(state, id).kind === 'cancelling'
}

export function applyQueuedMessage(draft: Pick<AgentStore, 'queuedCancels'>, id: string, event: QueuedMessageEvent): void {
  const next = queuedMessageMachine.transition(queuedMessageOf(draft, id), event)
  if (next.kind === 'queued') delete draft.queuedCancels[id]
  else draft.queuedCancels[id] = next
}

/** The stream took these messages into the transcript: any cancel still out for them lost. */
export function markQueuedRead(draft: Pick<AgentStore, 'queuedCancels'>, ids: Iterable<string>): void {
  for (const id of ids) {
    if (draft.queuedCancels[id]?.kind === 'cancelling') applyQueuedMessage(draft, id, { type: 'read' })
  }
}

/** The cancel for ``id`` ended: the caller has read its verdict. */
export function forgetQueuedMessage(draft: Pick<AgentStore, 'queuedCancels'>, id: string): void {
  delete draft.queuedCancels[id]
}

/** A switch to another session, or a new draft: nothing it held is cancelling. */
export function resetQueuedMessages(draft: Pick<AgentStore, 'queuedCancels'>): void {
  draft.queuedCancels = NO_QUEUED_CHANGES
}
