/**
 * One message sent from the composer (``web/src/AGENTS.md`` → State
 * machines): from the moment its optimistic bubble is shown until the
 * server answers. The send action holds it in a local; what happens to the
 * bubble is decided by where it ends.
 *
 * - ``accepted``: the turn runs; the bubble stays, under the server's id
 *   once it is known.
 * - ``queued``: the server holds the message back; it renders from the
 *   queue, so the bubble goes.
 * - ``rejected``: the send failed; the composer restores the draft, so a
 *   bubble left behind would show the text twice after a retry. It goes in
 *   the same move that records the failure.
 */
import { defineMachine } from '@/utils/machine'

export type OutgoingMessage =
  /** Sent, unanswered: the bubble ``blockId`` shows it. */
  | { kind: 'sending'; blockId: string }
  | { kind: 'accepted'; blockId: string }
  | { kind: 'queued'; blockId: string }
  | { kind: 'rejected'; blockId: string }

export type OutgoingEvent =
  /** The server started the turn; ``messageId`` is its id for the message, when it returned one. */
  | { type: 'accept'; messageId?: string | null }
  /** The server queued the message behind a turn it is already running. */
  | { type: 'queue' }
  /** The request failed. */
  | { type: 'reject' }

/** A message just sent, shown as the optimistic bubble ``blockId``. */
export const beginSend = (blockId: string): OutgoingMessage => ({ kind: 'sending', blockId })

export const outgoingMachine = defineMachine<OutgoingMessage, OutgoingEvent>('outgoing message', {
  sending: {
    accept: (s, e) => ({ kind: 'accepted', blockId: e.messageId ?? s.blockId }),
    queue: (s) => ({ kind: 'queued', blockId: s.blockId }),
    reject: (s) => ({ kind: 'rejected', blockId: s.blockId }),
  },
})

/** The bubble has to leave the live blocks: the message is queued or failed. */
export function dropsBubble(message: OutgoingMessage): boolean {
  return message.kind === 'queued' || message.kind === 'rejected'
}
