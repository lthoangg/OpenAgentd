import { defineMachine } from '@/utils/machine'

/**
 * One answer on its way to the server (``useQuestionResolver``): a
 * question's Send, a confirmation's Approve or Deny, a plan's Approve, a
 * secret's Save.
 *
 * - ``idle``: nothing in flight. A failure's message stays shown until the
 *   next try.
 * - ``sending``: the answer was posted. A second tap is refused here, so a
 *   double click posts once and the second post cannot come back as a false
 *   "resolved elsewhere".
 *
 * The hook keeps it in a ref and reads that, not the render's copy: two taps
 * in the same tick see the same render.
 */
export type QuestionSubmission = { kind: 'idle'; error: string | null; detail?: string | null } | { kind: 'sending' }

export type QuestionSubmissionEvent =
  /** The answer goes out. */
  | { type: 'send' }
  /** It was recorded, or the question was closed elsewhere: nothing to retry. */
  | { type: 'settled' }
  /** It failed; the form and draft stay for another try. ``message`` says what failed and what to do; ``detail`` is the raw cause. */
  | { type: 'failed'; message: string; detail: string | null }

export const NOT_SUBMITTING: QuestionSubmission = { kind: 'idle', error: null }

export const questionSubmissionMachine = defineMachine<QuestionSubmission, QuestionSubmissionEvent>('question submission', {
  idle: { send: () => ({ kind: 'sending' }) },
  sending: {
    settled: () => NOT_SUBMITTING,
    failed: (_, e) => ({ kind: 'idle', error: e.message, detail: e.detail }),
  },
})

export const isSubmitting = (s: QuestionSubmission): boolean => s.kind === 'sending'
export const submissionError = (s: QuestionSubmission): string | null => (s.kind === 'idle' ? s.error : null)
/** The raw cause of the last failure, for Details. */
export const submissionErrorDetail = (s: QuestionSubmission): string | null => (s.kind === 'idle' ? s.detail ?? null : null)
