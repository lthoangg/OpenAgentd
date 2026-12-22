/**
 * In-progress answers, keyed by question id.
 *
 * A half-filled answer must survive a remount: the dock unmounts when the user
 * switches sessions, opens a file, or rotates the device, and losing three
 * selections to a stray tap is worse than any staleness this cache can cause.
 * It is also persisted, so a reload or a crash keeps a half-typed answer.
 *
 * Module-level rather than store state — it is transient UI scratch space with
 * no subscribers, and keying by the (server-generated, unique) question id means
 * a draft can never leak into a different question. An answer the
 * server took drops the entry, and so does moving it to the message box
 * (``unsent-answer.ts``); any other is dropped once ``MAX_DRAFTS`` newer ones
 * exist.
 */
import { createPersistedDraftMap } from '@/lib/composer/persisted-drafts'

export interface QuestionDraft {
  /** Selected option labels per question index. */
  selected: Record<number, string[]>
  /** Free-text answer per question index (only used while ``custom`` is on). */
  customText: Record<number, string>
  /** Whether the "type your own answer" option is chosen, per question index. */
  customActive: Record<number, boolean>
  /** Which question the stepper is showing. */
  step: number
  /** The session and tool call that asked (``callKey``); absent in drafts older versions saved. */
  call?: string
  /** The user sent this answer and the server refused it: the question had closed. */
  refused?: boolean
}

/**
 * Only a handful can ever be live (one open question per session), but a long
 * session that asks repeatedly would otherwise grow this map without bound.
 */
const MAX_DRAFTS = 20

const drafts = createPersistedDraftMap<QuestionDraft>({ storageKey: 'oa.drafts.question.v1', max: MAX_DRAFTS })

function emptyQuestionDraft(): QuestionDraft {
  return { selected: {}, customText: {}, customActive: {}, step: 0 }
}

export function readQuestionDraft(questionId: string): QuestionDraft {
  return drafts.get(questionId) ?? emptyQuestionDraft()
}

export function writeQuestionDraft(questionId: string, draft: QuestionDraft): void {
  drafts.set(questionId, draft)
}

/** The newest draft ``matches`` accepts, with its question id. */
export function findQuestionDraft(matches: (draft: QuestionDraft) => boolean): [string, QuestionDraft] | undefined {
  return drafts.entries().reverse().find(([, draft]) => matches(draft))
}

/** Hear about every draft change, another window's included. */
export function watchQuestionDrafts(listener: () => void): () => void {
  return drafts.watch(listener)
}

/** Drop a resolved question's draft — it can never be edited again. */
export function forgetQuestionDraft(questionId: string): void {
  drafts.delete(questionId)
}

/** Test seam. */
export function clearQuestionDrafts(): void {
  drafts.clear()
}
