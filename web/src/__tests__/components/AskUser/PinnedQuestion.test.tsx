/**
 * On a phone the open ask_human question is pinned above the composer, so it
 * cannot scroll away; the transcript keeps a one-line note in its place
 * (mockup J6 6.1). Plan reviews are not pinned here.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))

const { AskUser, PinnedQuestion } = await import('@/components/AskUser')
const { useAgentStore } = await import('@/stores/useAgentStore')

const QUESTION = {
  id: 'q-1',
  sessionId: 's-1',
  toolCallId: 'call-1',
  questions: [{
    question: 'Where should I save the results?',
    header: 'Save',
    multiple: false,
    options: [{ label: 'Markdown in the repo', description: null, recommended: true }],
  }],
}

beforeEach(() => {
  useAgentStore.setState({ sessionId: 's-1', questionCard: questionCardOf(QUESTION as never), resolvedQuestions: {} })
})
afterEach(() => {
  cleanup()
  useAgentStore.setState({ questionCard: questionCardOf(null) })
})

describe('PinnedQuestion on a phone', () => {
  it('pins the open question above the composer', () => {
    render(<PinnedQuestion />)
    const pinned = document.querySelector('[data-question-pinned]')
    expect(pinned).toBeTruthy()
    expect(screen.getByText('Where should I save the results?')).toBeTruthy()
  })

  it('scrolls only the question, so the button stays in view', () => {
    render(<PinnedQuestion />)
    const send = screen.getByRole('button', { name: 'Skip' })
    expect(send.closest('.scroll-y')).toBeNull()
    expect(screen.getByText('Where should I save the results?').closest('.scroll-y')).not.toBeNull()
  })

  it('leaves no card in the transcript while the pinned one holds the form', () => {
    render(<><AskUser toolCallId="call-1" /><PinnedQuestion /></>)
    expect(screen.queryByText('Answer below')).toBeNull()
    expect(screen.queryByText('Needs you · a question')).toBeNull()
    expect(screen.getAllByText('Where should I save the results?')).toHaveLength(1)
  })

  it('answers in place where no composer holds the pinned card', () => {
    render(<AskUser toolCallId="call-1" />)
    expect(screen.getByText('Needs you · a question')).toBeTruthy()
    expect(screen.getByText('Where should I save the results?')).toBeTruthy()
  })

  it('takes the form back when the composer goes away, and hands it over when one returns', () => {
    const { rerender } = render(<><AskUser toolCallId="call-1" /><PinnedQuestion /></>)
    expect(screen.queryByText('Needs you · a question')).toBeNull()
    rerender(<AskUser toolCallId="call-1" />)
    expect(screen.getByText('Needs you · a question')).toBeTruthy()
    expect(screen.getAllByText('Where should I save the results?')).toHaveLength(1)
    rerender(<><AskUser toolCallId="call-1" /><PinnedQuestion /></>)
    expect(screen.queryByText('Needs you · a question')).toBeNull()
    expect(screen.getAllByText('Where should I save the results?')).toHaveLength(1)
  })

})
