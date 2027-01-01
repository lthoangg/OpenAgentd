/**
 * A question that expires while the user is typing: the typed answer moves to
 * an empty message box, and otherwise the expired card offers it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'

import { AskUser, useQuestionAwaitsUser } from '@/components/AskUser'
import { clearQuestionDrafts, forgetQuestionDraft, readQuestionDraft, writeQuestionDraft, type QuestionDraft } from '@/components/AskUser/draft-cache'
import { callKey, resetMovedAnswers, useExpiredAnswerToComposer } from '@/components/AskUser/unsent-answer'
import { composerRef } from '@/__tests__/helpers/chatview/composer-handle'
import type { PendingQuestion, QuestionItem } from '@/api/question-types'
import type { ContentBlock } from '@/api/types'
import { onComposerInsert } from '@/lib/composer/composer-insert'
import { useAgentStore } from '@/stores/useAgentStore'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

const INITIAL = useAgentStore.getState()

const item = (header: string, question: string): QuestionItem => ({
  header,
  question,
  multiple: false,
  options: [{ label: 'SQLite', description: null, recommended: true }, { label: 'Postgres', description: null, recommended: false }],
} as QuestionItem)

const QUESTION: PendingQuestion = {
  id: 'q-1',
  sessionId: 's-1',
  toolCallId: 'call-1',
  questions: [item('Database', 'Which database?')],
  expiresAt: 1,
}

const typed = (text: string, more: Partial<QuestionDraft> = {}): QuestionDraft => ({
  selected: {}, customText: { 0: text }, customActive: { 0: true }, step: 0, call: callKey('s-1', 'call-1'), ...more,
})

/** The composer as the hook sees it: what it holds, and what arrives. */
function mountComposer(empty: boolean) {
  const appended: string[] = []
  const ref = composerRef({ isEmpty: () => empty, appendValue: (text) => { appended.push(text) } })
  renderHook(() => useExpiredAnswerToComposer(ref))
  return appended
}

const close = async (reason: 'expired' | 'dismissed' | 'superseded' | 'resolved_elsewhere') => {
  await act(async () => {
    useAgentStore.getState().resolveQuestion('q-1', null, reason)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  clearQuestionDrafts()
  resetMovedAnswers()
  useAgentStore.setState({ sessionId: 's-1', questionCard: questionCardOf(QUESTION), resolvedQuestions: {} })
})

afterEach(() => {
  cleanup()
  useAgentStore.setState(INITIAL, true)
})

describe('a question that expires while an answer is typed', () => {
  it('moves the typed answer to an empty message box, and the card says so', async () => {
    writeQuestionDraft('q-1', typed('SQLite, because it works offline'))
    const appended = mountComposer(true)
    render(<AskUser toolCallId="call-1" />)

    await close('expired')

    expect(appended).toEqual(['SQLite, because it works offline'])
    expect(screen.getByText('Expired without a reply. Your answer was moved to the message box.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Use my answer' })).toBeNull()
    // Moved, not copied: nothing offers it a second time.
    expect(readQuestionDraft('q-1').customText).toEqual({})
  })

  it('leaves a message box that holds something alone, and offers the answer on the card', async () => {
    writeQuestionDraft('q-1', typed('SQLite'))
    const appended = mountComposer(false)
    const inserted: string[] = []
    const off = onComposerInsert((text) => { inserted.push(text) })
    render(<AskUser toolCallId="call-1" />)

    await close('expired')
    expect(appended).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Use my answer' }))
    off()

    expect(inserted).toEqual(['SQLite'])
    expect(screen.queryByRole('button', { name: 'Use my answer' })).toBeNull()
    expect(screen.getByText(/Your answer was moved to the message box\./)).toBeTruthy()
  })

  it('names each question when the form had several, and leaves out the ones without an answer', async () => {
    useAgentStore.setState({
      questionCard: questionCardOf({ ...QUESTION, questions: [item('Database', 'Which database?'), item('Cache', 'Which cache?'), item('Host', 'Where?')] }),
    })
    writeQuestionDraft('q-1', typed('', { selected: { 0: ['Postgres'] }, customText: { 2: 'my own server' }, customActive: { 2: true } }))
    const appended = mountComposer(true)

    await close('expired')

    expect(appended).toEqual(['Database: Postgres\nHost: my own server'])
  })

  it('does not write a picked option into the message box on its own, but offers it', async () => {
    writeQuestionDraft('q-1', typed('', { selected: { 0: ['Postgres'] }, customText: {}, customActive: {} }))
    const appended = mountComposer(true)
    render(<AskUser toolCallId="call-1" />)

    await close('expired')

    expect(appended).toEqual([])
    expect(screen.getByRole('button', { name: 'Use my answer' })).toBeTruthy()
  })

  // Answered on another device, dismissed, or replaced by a message: the
  // agent has its reply, and a second one would only repeat it.
  for (const reason of ['dismissed', 'superseded', 'resolved_elsewhere'] as const) {
    it(`moves and offers nothing for a question that closed as ${reason}`, async () => {
      writeQuestionDraft('q-1', typed('SQLite'))
      const appended = mountComposer(true)
      render(<AskUser toolCallId="call-1" />)

      await close(reason)

      expect(appended).toEqual([])
      expect(screen.queryByRole('button', { name: 'Use my answer' })).toBeNull()
    })
  }

  it('offers an answer whose Send came too late', async () => {
    writeQuestionDraft('q-1', typed('SQLite', { refused: true }))
    mountComposer(true)
    render(<AskUser toolCallId="call-1" />)
    await close('resolved_elsewhere')
    expect(screen.getByRole('button', { name: 'Use my answer' })).toBeTruthy()
  })

  it('stops offering an answer another window has taken', async () => {
    writeQuestionDraft('q-1', typed('SQLite'))
    mountComposer(false)
    render(<AskUser toolCallId="call-1" />)
    await close('expired')
    expect(screen.getByRole('button', { name: 'Use my answer' })).toBeTruthy()
    act(() => forgetQuestionDraft('q-1'))
    expect(screen.queryByRole('button', { name: 'Use my answer' })).toBeNull()
  })

  it('still offers the answer after a reload, when only the saved result says it expired', () => {
    writeQuestionDraft('q-1', typed('SQLite'))
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })
    render(
      <AskUser
        toolCallId="call-1"
        args={JSON.stringify({ questions: QUESTION.questions })}
        result="No reply in 4 minutes. Finish what does not depend on the answer."
      />,
    )
    expect(screen.getByRole('button', { name: 'Use my answer' })).toBeTruthy()
  })

  it('keeps the card out of the work fold while it offers the answer, and folds it once used', () => {
    writeQuestionDraft('q-1', typed('SQLite'))
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })
    const block = { id: 'b', type: 'tool', content: '', toolName: 'ask_human', toolCallId: 'call-1', toolDone: true, toolResult: 'No reply in 4 minutes.' } as ContentBlock
    const blocks = [block]
    const { result } = renderHook(() => useQuestionAwaitsUser(blocks, true))
    expect(result.current(block)).toBe(true)
    act(() => forgetQuestionDraft('q-1'))
    expect(result.current(block)).toBe(false)
  })

  it('never offers an answer typed in another session, even under the same call id', () => {
    writeQuestionDraft('q-9', typed('secret', { call: callKey('s-2', 'call-1') }))
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })
    render(<AskUser toolCallId="call-1" args={JSON.stringify({ questions: QUESTION.questions })} result="No reply in 4 minutes." />)
    expect(screen.queryByRole('button', { name: 'Use my answer' })).toBeNull()
  })
})
