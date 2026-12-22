/**
 * The answer a person was still writing when its question expired.
 *
 * The question card keeps every answer as a draft (``draft-cache.ts``). When
 * the question expires with typed text in it, the answer moves to the message
 * box, unless that box already holds something: then the expired card in the
 * transcript offers it ("Use my answer"), also after a reload, since the
 * draft names the tool call that asked. Picked options alone are only
 * offered: a click is quick to repeat, and unasked text in the box is not
 * welcome.
 */
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import { create } from 'zustand'

import type { QuestionItem } from '@/api/question-types'
import { requestComposerInsert } from '@/lib/composer/composer-insert'
import { useAgentStore } from '@/stores/useAgentStore'
import type { InputComposerHandle } from '../InputComposer'
import { findQuestionDraft, forgetQuestionDraft, watchQuestionDrafts, type QuestionDraft } from './draft-cache'

/** What a draft is filed under for the card that outlives the question: a call id alone can repeat in another session. */
export function callKey(sessionId: string, toolCallId: string): string {
  return `${sessionId}/${toolCallId}`
}

/** Collapse a draft into the wire shape. */
export function toAnswers(questions: QuestionItem[], draft: QuestionDraft): string[][] {
  return questions.map((item, index) => {
    const selected = draft.selected[index] ?? []
    if (!draft.customActive[index]) return selected
    const text = (draft.customText[index] ?? '').trim()
    // A chosen-but-blank free-text answer is a skip, not an empty string: the
    // backend would otherwise show the model an answer the user never gave.
    if (!text) return item.multiple ? selected : []
    return item.multiple ? [...selected, text] : [text]
  })
}

/** Calls whose answer went to the message box, for the card's wording. */
const useMovedAnswers = create<{ moved: Record<string, true> }>(() => ({ moved: {} }))

interface UnsentAnswer {
  questionId: string
  text: string
  /** It holds text the user typed, not only picked options. */
  typed: boolean
}

function findUnsentAnswer(call: string, questions: QuestionItem[]): UnsentAnswer | null {
  const found = findQuestionDraft((draft) => draft.call === call)
  if (!found) return null
  const [questionId, draft] = found
  const lines = toAnswers(questions, draft).flatMap((answer, index) => {
    if (answer.length === 0) return []
    const { header, question } = questions[index]
    return [questions.length > 1 ? `${header || question}: ${answer.join(', ')}` : answer.join(', ')]
  })
  if (lines.length === 0) return null
  const typed = questions.some((_, index) => draft.customActive[index] && (draft.customText[index] ?? '').trim() !== '')
  return { questionId, text: lines.join('\n'), typed }
}

function markMoved(call: string, questionId: string): void {
  forgetQuestionDraft(questionId)
  useMovedAnswers.setState((state) => ({ moved: { ...state.moved, [call]: true } }))
}

/**
 * Whether a closed card gives the user's answer back: the question expired,
 * or the user's own Send came too late. A question answered on another device
 * offers nothing: the agent has its answer.
 */
export function offersAnswer(call: string, reason: string | null): boolean {
  const draft = findQuestionDraft((entry) => entry.call === call)?.[1]
  if (!draft || (reason !== 'expired' && !draft.refused)) return false
  return Object.values(draft.selected).some((labels) => labels.length > 0)
    || Object.entries(draft.customActive).some(([index, active]) => active && (draft.customText[Number(index)] ?? '').trim() !== '')
}

/** For a closed card: whether its answer was moved, and the button's action while there is one to use. */
export function useUnsentAnswer(toolCallId: string | undefined, reason: string | null, questions: QuestionItem[]): { moved: boolean; use: (() => void) | null } {
  const sessionId = useAgentStore((state) => state.sessionId)
  const call = sessionId && toolCallId ? callKey(sessionId, toolCallId) : ''
  const moved = useMovedAnswers((state) => state.moved[call] === true)
  const offered = useSyncExternalStore(watchQuestionDrafts, () => offersAnswer(call, reason))
  if (moved || !offered) return { moved, use: null }
  return {
    moved,
    use: () => {
      const answer = findUnsentAnswer(call, questions)
      if (!answer) return
      requestComposerInsert(answer.text)
      markMoved(call, answer.questionId)
    },
  }
}

/** Moves a typed answer into the message box when its question expires on screen. */
export function useExpiredAnswerToComposer(composerRef: RefObject<InputComposerHandle | null>): void {
  const sessionId = useAgentStore((state) => state.sessionId)
  const resolvedQuestions = useAgentStore((state) => state.resolvedQuestions)
  const seen = useRef(resolvedQuestions)
  useEffect(() => {
    const before = seen.current
    seen.current = resolvedQuestions
    if (!sessionId || before === resolvedQuestions) return
    for (const [toolCallId, resolved] of Object.entries(resolvedQuestions)) {
      if (resolved.reason !== 'expired' || before[toolCallId]) continue
      // The next task: the box is hidden behind the question until this
      // update has rendered, and a hidden box takes no focus.
      setTimeout(() => {
        const composer = composerRef.current
        if (useAgentStore.getState().sessionId !== sessionId || !composer?.isEmpty()) return
        const call = callKey(sessionId, toolCallId)
        const answer = findUnsentAnswer(call, resolved.questions)
        if (!answer?.typed) return
        composer.appendValue(answer.text, { paragraph: true })
        markMoved(call, answer.questionId)
        // The answer's own text box just went away: typing goes on in this
        // one. Focus that is somewhere else stays there.
        if (document.activeElement === document.body) composer.focus({ expand: false })
      }, 0)
    }
  }, [sessionId, resolvedQuestions, composerRef])
}

/** Test seam. */
export function resetMovedAnswers(): void {
  useMovedAnswers.setState({ moved: {} })
}
