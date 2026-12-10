import { defineMachine } from '@/utils/machine'

/**
 * One approval card's answer (``ApprovalCard``), from the buttons to the
 * server.
 *
 * - ``choosing``: the three buttons. A failure's message stays until the next try.
 * - ``explaining``: Deny was pressed; the optional "tell the agent why"
 *   field is open, with Deny and Back.
 * - ``sending``: the choice was posted; every button is off, so a double
 *   click posts once.
 *
 * The card goes away when the server says it closed (``approval_resolved``),
 * so there is no "done" state; the component is keyed by the card's id.
 */
export type ApprovalAnswer =
  | { kind: 'choosing'; error: string | null }
  | { kind: 'explaining' }
  | { kind: 'sending'; decision: 'allow_once' | 'always_allow' | 'deny' }

export type ApprovalAnswerEvent =
  | { type: 'explain' }
  | { type: 'back' }
  | { type: 'send'; decision: 'allow_once' | 'always_allow' | 'deny' }
  /** The server took it; the card closes with the event that follows. */
  | { type: 'settled' }
  | { type: 'failed'; message: string }

export const CHOOSING: ApprovalAnswer = { kind: 'choosing', error: null }

export const approvalAnswerMachine = defineMachine<ApprovalAnswer, ApprovalAnswerEvent>('approval answer', {
  choosing: {
    explain: () => ({ kind: 'explaining' }),
    send: (_, e) => ({ kind: 'sending', decision: e.decision }),
  },
  explaining: {
    back: () => CHOOSING,
    send: (_, e) => ({ kind: 'sending', decision: e.decision }),
  },
  sending: {
    settled: () => CHOOSING,
    failed: (_, e) => ({ kind: 'choosing', error: e.message }),
  },
})

export const answerStep = (s: ApprovalAnswer, e: ApprovalAnswerEvent): ApprovalAnswer => approvalAnswerMachine.transition(s, e)
