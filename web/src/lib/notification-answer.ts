/**
 * An answer chosen on a push's action (the phone's "Yes" / "No" buttons on a
 * Needs you notification). The action only opens the app: the answer waits
 * here, in sessionStorage, which outlives the reload a server switch does,
 * and is sent over the app's own signed-in connection once its session is
 * open. It goes only to the question the push named, and only as one of
 * that question's options; anything else leaves the question for the
 * person to answer on screen.
 */
import { answerQuestion, getPendingQuestion } from '@/api/client'

const KEY = 'oa-notification-answer'
/** An answer older than this (a slow switch, a forgotten tab) is not sent. */
export const ANSWER_MAX_AGE_MS = 120_000

export interface NotificationAnswer {
  sessionId: string
  questionId: string
  answer: string
}

/** Keep `answer` for when its session opens. */
export function holdNotificationAnswer(answer: NotificationAnswer): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ ...answer, at: Date.now() }))
  } catch {
    // Storage blocked: the session still opens, with its question on screen.
  }
}

/** The answer held for `sessionId`, once; null when none, another session's, or too old. */
export function takeNotificationAnswer(sessionId: string, now: number = Date.now()): NotificationAnswer | null {
  let raw: string | null
  try {
    raw = window.sessionStorage.getItem(KEY)
    if (raw === null) return null
    const parsed = JSON.parse(raw) as Partial<NotificationAnswer & { at: number }> | null
    if (!parsed || parsed.sessionId !== sessionId) return null
    window.sessionStorage.removeItem(KEY)
    const { questionId, answer, at } = parsed
    if (typeof questionId !== 'string' || typeof answer !== 'string' || typeof at !== 'number') return null
    if (now - at > ANSWER_MAX_AGE_MS || at > now + 5_000) return null
    return { sessionId, questionId, answer }
  } catch {
    return null
  }
}

export type AnswerOutcome = 'sent' | 'none' | 'stale' | 'failed'

/**
 * Sends the answer held for `sessionId`, if any. `stale` when its question
 * is no longer the open one or no longer offers that option (answered
 * elsewhere, or a newer question): nothing is sent then.
 */
export async function sendNotificationAnswer(sessionId: string): Promise<AnswerOutcome> {
  const held = takeNotificationAnswer(sessionId)
  if (!held) return 'none'
  try {
    const { question } = await getPendingQuestion(sessionId)
    const [only] = question?.questions ?? []
    const offered = question?.id === held.questionId && question.questions.length === 1 && !only?.multiple
      && only?.options.some((o) => o.label.trim() === held.answer)
    if (!question || !offered) return 'stale'
    await answerQuestion(sessionId, question.id, [[held.answer]])
    return 'sent'
  } catch {
    return 'failed'
  }
}

/** Sends the held answer and tells the person when it could not go. */
export async function sendNotificationAnswerWithNotice(sessionId: string): Promise<void> {
  const outcome = await sendNotificationAnswer(sessionId)
  if (outcome === 'none' || outcome === 'sent') return
  const { useToastStore } = await import('@/stores/useToastStore')
  useToastStore.getState().push(outcome === 'stale'
    ? { tone: 'info', title: 'That question was already answered' }
    : { tone: 'error', title: "Couldn't send your answer", description: 'Answer it in the session.' })
}

/** Sends whatever answer is held, to its own session. */
export async function sendHeldNotificationAnswer(): Promise<void> {
  let sessionId: unknown
  try {
    sessionId = (JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as { sessionId?: unknown } | null)?.sessionId
  } catch {
    return
  }
  if (typeof sessionId === 'string') await sendNotificationAnswerWithNotice(sessionId)
}
