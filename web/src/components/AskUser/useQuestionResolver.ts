/**
 * Answer the open question — from its card, or from the composer.
 *
 * Both surfaces go through here so an answer is recorded, the draft dropped,
 * and a question another device already closed handled the same way.
 */
import { useRef, useState } from 'react'

import { answerQuestion } from '@/api/client'
import type { PendingQuestion } from '@/api/question-types'
import { softHapticFeedback } from '@/lib/haptics'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries/keys'
import { useAgentStore } from '@/stores/useAgentStore'
import { useToastStore } from '@/stores/useToastStore'
import { forgetQuestionDraft, readQuestionDraft, writeQuestionDraft } from './draft-cache'
import {
  NOT_SUBMITTING,
  isSubmitting,
  questionSubmissionMachine as machine,
  submissionError,
  submissionErrorDetail,
  type QuestionSubmissionEvent,
} from './question-submission-state'

/** The raw cause of a failure, shown behind Details. */
function causeText(cause: unknown): string | null {
  if (cause instanceof Error && cause.message) return cause.message
  return typeof cause === 'string' && cause ? cause : null
}

/**
 * The server's "this question is not open any more" reply (see
 * ``_open_question_or_conflict`` / ``_resolve_or_conflict`` in
 * ``routes/agent/questions.py``). Another window or device got there first, or
 * a new message superseded the question. Duck-typed on ``status`` rather than
 * on the client's error class so the check does not depend on which module
 * threw.
 */
function isAlreadyResolved(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    (cause as { status?: unknown }).status === 409
  )
}

export function useQuestionResolver(question: PendingQuestion | null) {
  const sessionId = useAgentStore((state) => state.sessionId)
  const resolveQuestion = useAgentStore((state) => state.resolveQuestion)
  const markTurnResuming = useAgentStore((state) => state.markTurnResuming)
  // The machine sits in a ref so a second tap in the same tick reads where it
  // is now, not what the render saw; the state mirrors it for drawing.
  const submission = useRef(NOT_SUBMITTING)
  const [state, setState] = useState(NOT_SUBMITTING)
  const move = (event: QuestionSubmissionEvent) => {
    submission.current = machine.transition(submission.current, event)
    setState(submission.current)
  }

  const resolve = async (
    questionId: string,
    action: () => Promise<{ resumed: boolean }>,
    failure: string,
    answers: string[][],
    onAnswered?: () => void,
  ) => {
    if (!machine.can(submission.current, { type: 'send' })) return
    move({ type: 'send' })
    try {
      const outcome = await action()
      forgetQuestionDraft(questionId)
      // Record the outcome here as well as on the broadcast. Either can land
      // first; the store guard makes the second a no-op. Clearing without
      // recording would strand the card in "waiting" — the broadcast then has
      // no open question left to attach the outcome to.
      resolveQuestion(questionId, answers, null)
      // A confirmation the user applied may have added, hidden or moved a
      // workspace (and its sessions) or changed its groups; the card's kind
      // does not reach the client, and answers are rare, so the sidebar
      // reads them again after any answer.
      void queryClient.invalidateQueries({ queryKey: queryKeys.coding.tree() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
      if (outcome.resumed) {
        // The restarted turn adds no user block, so nothing else marks it
        // live until its first token — show the "about to respond" dots now.
        markTurnResuming()
      } else {
        useToastStore.getState().push({
          tone: 'error',
          title: 'Answer saved, but the agent did not restart',
          description: 'Send a message to continue the turn.',
        })
      }
    } catch (cause) {
      // Retrying cannot succeed: the row is gone. Close the card with what we
      // know; the persisted result shows the real outcome on the next load.
      // (Normally the resolution broadcast already closed it, and the store
      // guard makes this a no-op.)
      if (isAlreadyResolved(cause)) {
        // The answer never arrived: a plain question's closed card hands it
        // back (``unsent-answer.ts``).
        if (question?.expiresAt === undefined) forgetQuestionDraft(questionId)
        else writeQuestionDraft(questionId, { ...readQuestionDraft(questionId), refused: true })
        resolveQuestion(questionId, null, 'resolved_elsewhere')
        move({ type: 'settled' })
        return
      }
      // Keep the form and the draft: the selection is still valid and the user
      // should be able to retry without re-picking anything.
      move({ type: 'failed', message: `${failure} Try again.`, detail: causeText(cause) })
      return
    }
    move({ type: 'settled' })
    onAnswered?.()
  }

  return {
    submitting: isSubmitting(state),
    /** What failed and what to do, in one line. */
    error: submissionError(state),
    /** The raw cause, for Details. */
    errorDetail: submissionErrorDetail(state),
    /**
     * ``options.keepGoing``: a plan approval that also starts a goal (see
     * ``answerQuestion``). ``onAnswered`` runs once the server took this
     * answer (not when another device got there first, nor on a failure).
     */
    answer: (answers: string[][], options?: { keepGoing?: { maxTurns?: number } }, onAnswered?: () => void) => {
      if (!question || !sessionId) return
      // Every answer goes through here: a question's Send, a confirmation's
      // Approve or Deny, the composer's reply and a plan's Approve.
      softHapticFeedback()
      void resolve(question.id, () => answerQuestion(sessionId, question.id, answers, options), "Couldn't send the answer.", answers, onAnswered)
    },
  }
}
