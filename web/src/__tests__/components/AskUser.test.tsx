/**
 * AskUser — the inline transcript card.
 *
 * It renders in the tool call's place, so which of its two states it shows is
 * decided per *tool call*, not per session: an old question further up the
 * transcript must stay resolved while a new one below it is open.
 *
 * The other thing under test is the gap between answering and the post-turn
 * reconcile. The persisted tool result is only rewritten server-side, so for
 * the rest of the turn the row still says "waiting for the user" — the card has
 * to prefer the locally recorded outcome or it shows the wrong state for
 * seconds at a time.
 */
import { describe, it, expect, afterEach, beforeEach, mock } from 'bun:test'
import '@testing-library/jest-dom'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

const answerQuestion = mock(async () => ({ status: 'answered', resumed: true }))
// `markTurnResuming` may reopen the session stream after an answer.
const agentStream = mock(() => {})
mock.module('@/api/client', () => ({ answerQuestion, agentStream }))

const pushToast = mock(() => {})
mock.module('@/stores/useToastStore', () => ({
  useToastStore: { getState: () => ({ push: pushToast }) },
}))

import { AskUser } from '@/components/AskUser'
import { clearQuestionDrafts } from '@/components/AskUser/draft-cache'
import { TRANSCRIPT_CARD } from '@/components/ui/panel-tokens'
import { useAgentStore } from '@/stores/useAgentStore'
import type { PendingQuestion } from '@/api/question-types'
import { runOf } from '@/stores/useAgentStore/run-state'
import { questionCardOf, openQuestion } from '@/stores/useAgentStore/question-state'
import { linkOf } from '@/stores/useAgentStore/link-state'

const PLACEHOLDER =
  'Waiting for the user to answer. Do not continue until their reply arrives.'

const QUESTION: PendingQuestion = {
  id: 'q-1',
  sessionId: 's-1',
  toolCallId: 'call-1',
  questions: [
    {
      question: 'Which package manager?',
      header: 'Package manager',
      multiple: false,
      options: [
        { label: 'pnpm', description: null, recommended: true },
        { label: 'bun', description: null, recommended: false },
      ],
    },
  ],
}

beforeEach(() => {
  answerQuestion.mockClear()
  pushToast.mockClear()
  answerQuestion.mockImplementation(async () => ({ status: 'answered', resumed: true }))
  clearQuestionDrafts()
  useAgentStore.setState({
    sessionId: 's-1',
    streamLink: linkOf(true),
    questionCard: questionCardOf(QUESTION),
    resolvedQuestions: {},
  })
})

afterEach(() => {
  cleanup()
  useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })
})

describe('AskUser — waiting state', () => {
  it('shows the form for the tool call that owns the open question', () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.getByRole('radio', { name: /pnpm/ })).toBeInTheDocument()
    // Nothing picked yet: Send is still there and says it skips.
    expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled()
    expect(screen.getByText('Nothing picked: Send skips this question.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /bun/ }))
    expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled()
    expect(screen.queryByText('Nothing picked: Send skips this question.')).toBeNull()
  })

  it('offers no Dismiss or Skip button on the open card', () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.queryByRole('button', { name: /dismiss|skip/i })).toBeNull()
  })

  it('does not show the form on a different tool call', () => {
    const { container } = render(<AskUser toolCallId="call-OTHER" result={PLACEHOLDER} />)

    expect(screen.queryByRole('radio', { name: /pnpm/ })).toBeNull()
    expect(container.querySelector('[data-question-waiting]')).toBeNull()
  })

  it('marks the open card, so the timeline can point at it', () => {
    const { container } = render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(container.querySelector('[data-question-waiting]')).not.toBeNull()
  })

  it('never renders the placeholder written for the model', () => {
    const { container } = render(
      <AskUser toolCallId="call-1" result={PLACEHOLDER} />,
    )

    expect(container.textContent).not.toContain('Do not continue')
  })

  it('offers no collapse control — an open question must not be hideable', () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    const buttons = screen.getAllByRole('button').map((b) => b.textContent ?? '')
    expect(buttons.some((label) => /expand|collapse|show more/i.test(label))).toBe(false)
  })

  it('posts the answer for the open question', async () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    fireEvent.click(screen.getByRole('radio', { name: /bun/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(answerQuestion).toHaveBeenCalledTimes(1))
    expect(answerQuestion.mock.calls[0]).toEqual(['s-1', 'q-1', [['bun']]])
    await waitFor(() => expect(openQuestion(useAgentStore.getState())).toBeNull())
  })

  it('sends an empty answer when Send is pressed with nothing picked', async () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(answerQuestion).toHaveBeenCalledTimes(1))
    expect(answerQuestion.mock.calls[0]).toEqual(['s-1', 'q-1', [[]]])
  })

  it('warns when the answer saved but the turn did not restart', async () => {
    answerQuestion.mockImplementation(async () => ({ status: 'answered', resumed: false }))
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(pushToast).toHaveBeenCalledTimes(1))
  })

  it('keeps the form and the selection when the answer fails to send', async () => {
    answerQuestion.mockImplementation(async () => { throw new Error('Network unreachable') })
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    fireEvent.click(screen.getByRole('radio', { name: /bun/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    // What failed and what to do; the cause waits behind Details.
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Couldn't send the answer. Try again."))
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from the answer' }))
    expect(screen.getByText(/Network unreachable/)).toBeTruthy()
    expect(screen.getByRole('radio', { name: /bun/ })).toBeChecked()
  })

  /**
   * 409 is the server saying the question is not open any more — another
   * window or device already resolved it, or a new message superseded it. The
   * form cannot succeed on retry (the row is gone), so keeping it up with an
   * error strands the user until a reload. Close the card instead; the
   * persisted result shows the real outcome on the next history load.
   */
  it('closes the card when the server says the question is already resolved', async () => {
    answerQuestion.mockImplementation(async () => {
      throw Object.assign(new Error('Question already resolved.'), { status: 409 })
    })
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(openQuestion(useAgentStore.getState())).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: /send|skip/i })).toBeNull()
    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    expect(pushToast).not.toHaveBeenCalled()
  })
})

describe('AskUser — resolved state', () => {
  it('shows the answer immediately, before the tool result is rewritten', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: QUESTION.questions, answers: [['bun']], reason: null },
      },
    })

    const { container } = render(
      // Still the placeholder: the server rewrites it only when the turn ends.
      <AskUser toolCallId="call-1" result={PLACEHOLDER} />,
    )

    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    expect(screen.getByText('bun')).toBeInTheDocument()
    expect(container.textContent).not.toContain('Waiting for the user')
  })

  it('reports a dismissal', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: QUESTION.questions, answers: null, reason: 'dismissed' },
      },
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.getByText(/dismissed/i)).toBeInTheDocument()
  })

  it('marks a question the user skipped', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: QUESTION.questions, answers: [[]], reason: null },
      },
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.getByText(/skipped/i)).toBeInTheDocument()
  })

  it('wraps a long URL in the answered summary instead of clipping it', () => {
    const url = `https://example.com/${'a'.repeat(200)}`
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': {
          questions: [{ ...QUESTION.questions[0], question: `Use ${url}?` }],
          answers: [[url]],
          reason: null,
        },
      },
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.getByText(`Use ${url}?`).className).toContain('[overflow-wrap:anywhere]')
    expect(screen.getByText(url).className).toContain('[overflow-wrap:anywhere]')
  })

  it('parses the persisted sentence on a cold load, dropping the model instructions', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    const { container } = render(
      <AskUser
        toolCallId="call-1"
        result={
          'User has answered your questions: "Which package manager?"="pnpm". ' +
          "Continue with the user's answers in mind."
        }
      />,
    )

    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    expect(screen.getByText('pnpm')).toBeInTheDocument()
    expect(container.textContent).not.toContain('Continue with')
  })

  it('says it will ask while its turn runs and the question has not opened here yet', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {},
      sessionRun: runOf(true),
      agentStreams: liveTurnWith('call-1'),
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.getByText('Asking…')).toBeInTheDocument()
    expect(screen.queryByText('Needs you · a question')).toBeNull()
    useAgentStore.setState({ sessionRun: runOf(false), agentStreams: {} })
  })

  it('does not wait forever: with the turn over and no question open, it says no answer was recorded', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {}, sessionRun: runOf(false) })

    render(<AskUser toolCallId="call-1" args={JSON.stringify({ questions: QUESTION.questions })} result={PLACEHOLDER} />)

    expect(screen.queryByText(/waiting for an answer/i)).toBeNull()
    expect(screen.getByText('No answer recorded')).toBeInTheDocument()
    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    expect(screen.getByText('Your input')).toBeInTheDocument()
  })

  it('shows a dismissal recorded on the server', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    render(
      <AskUser toolCallId="call-1" result="Question(s) being dismissed." />,
    )

    expect(screen.getByText(/dismissed/i)).toBeInTheDocument()
  })
})

/**
 * Resolving is a race: the POST reply and the broadcast of the same resolution
 * arrive independently, and either can land first. Whichever wins has to record
 * the outcome, because the loser finds nothing left to match on — and a card
 * with no recorded outcome falls back to "waiting", which is the one state that
 * is definitely wrong once the user has acted.
 */
describe('AskUser — resolution ordering', () => {
  it('keeps the answer when the POST reply beats the broadcast', async () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    fireEvent.click(screen.getByRole('radio', { name: /bun/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(openQuestion(useAgentStore.getState())).toBeNull())

    // The broadcast lands afterwards, with the open question already closed.
    useAgentStore.getState()._handleSSEEvent('question_answered', {
      question_id: 'q-1',
      session_id: 's-1',
      answers: [['bun']],
    })

    await waitFor(() => expect(screen.getByText('bun')).toBeInTheDocument())
    expect(screen.queryByText(/waiting for an answer/i)).toBeNull()
  })

  it('shows a dismissal broadcast while the card is open, in place of the form', async () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    useAgentStore.getState()._handleSSEEvent('question_dismissed', {
      question_id: 'q-1',
      session_id: 's-1',
      reason: 'dismissed',
    })

    await waitFor(() => expect(screen.getByText(/dismissed/i)).toBeInTheDocument())
    expect(openQuestion(useAgentStore.getState())).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByText(/waiting for an answer/i)).toBeNull()
  })

  it('keeps the answer when the broadcast beats the POST reply', async () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    fireEvent.click(screen.getByRole('radio', { name: /bun/ }))
    useAgentStore.getState()._handleSSEEvent('question_answered', {
      question_id: 'q-1',
      session_id: 's-1',
      answers: [['bun']],
    })
    // The local path still runs and must not undo what the broadcast recorded.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(screen.getByText('bun')).toBeInTheDocument())
    expect(screen.queryByText(/waiting for an answer/i)).toBeNull()
  })
})

/**
 * A question that ended without an answer still has to say *what was asked*.
 * "Dismissed" on its own is unreadable weeks later, and it is the one case
 * where the transcript holds no answer text to infer the question from.
 * Minimised: the question lines only, no options and no controls.
 */
describe('AskUser — closed without an answer', () => {
  it('still lists the questions it asked when dismissed', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: QUESTION.questions, answers: null, reason: 'dismissed' },
      },
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    expect(screen.getByText(/dismissed/i)).toBeInTheDocument()
  })

  it('distinguishes a superseded question from a dismissal', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: QUESTION.questions, answers: null, reason: 'superseded' },
      },
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    expect(screen.getByText(/superseded/i)).toBeInTheDocument()
  })

  it('stays minimised — no options and no controls survive the resolution', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: QUESTION.questions, answers: null, reason: 'dismissed' },
      },
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText('pnpm')).toBeNull()
  })

  it('recovers the questions from the tool call args on a cold load', () => {
    // Nothing in the store and nothing in the result sentence: the args are the
    // only surviving record of what was asked.
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    render(
      <AskUser
        toolCallId="call-1"
        args={JSON.stringify({ questions: QUESTION.questions })}
        result="Question(s) being dismissed."
      />,
    )

    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    expect(screen.getByText(/dismissed/i)).toBeInTheDocument()
  })

  it('reads a superseded resolution back from the persisted sentence', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    render(
      <AskUser
        toolCallId="call-1"
        args={JSON.stringify({ questions: QUESTION.questions })}
        result="Superseded — the user sent a new instruction instead of answering."
      />,
    )

    expect(screen.getByText(/superseded/i)).toBeInTheDocument()
    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
  })

  it('survives unparseable tool call args', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    render(
      <AskUser
        toolCallId="call-1"
        args="{not json"
        result="Question(s) being dismissed."
      />,
    )

    expect(screen.getByText(/dismissed/i)).toBeInTheDocument()
  })

  /**
   * The agent loop refuses a second ``ask_user`` in a resumed turn and writes
   * ``ASK_BUDGET_EXHAUSTED`` as the tool result (core.py). The card must not
   * present that as a question the user somehow missed — nothing was ever
   * open, so "Closed without an answer" reads as a bug.
   */
  it('labels a budget-refused ask as not asked, not as closed without an answer', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    const { container } = render(
      <AskUser
        toolCallId="call-1"
        args={JSON.stringify({ questions: QUESTION.questions })}
        result={
          'You already used your one interruption for this turn. Continue with your ' +
          'best judgment, or finish and raise anything outstanding in your reply.'
        }
      />,
    )

    expect(container.textContent).not.toContain('Closed without an answer')
    expect(screen.getByText(/not asked/i)).toBeInTheDocument()
    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    // Resolved framing, not an outstanding request.
    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
  })

  /**
   * Parallel ``ask_user`` calls are folded into one card; the duplicates get
   * ``ASK_MERGED_INTO_PRIMARY`` as their result. Same rule: never "Closed
   * without an answer" for a question the primary card actually carried.
   */
  it('labels a merged duplicate ask as merged, not as closed without an answer', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    const { container } = render(
      <AskUser
        toolCallId="call-2"
        args={JSON.stringify({ questions: QUESTION.questions })}
        result={
          'Merged into your other ask_user call — the user sees a single card ' +
          'with every question.'
        }
      />,
    )

    expect(container.textContent).not.toContain('Closed without an answer')
    expect(screen.getByText(/merged/i)).toBeInTheDocument()
    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
  })
})

/**
 * Loop-side endings that never opened a question. Each writes its own
 * sentence onto the tool row (schema validation runs before the tool body,
 * ``ask_user`` refuses without a call id, and a restart heals the orphaned
 * call with a stub) — none of which involve the user, so "Closed without an
 * answer" misreports every one of them as a question the user lost.
 */
describe('AskUser — asks that failed before a question opened', () => {
  it('labels an args-validation failure as never asked', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    const { container } = render(
      <AskUser
        toolCallId="call-1"
        args={JSON.stringify({ questions: QUESTION.questions })}
        result={
          "Error: Invalid arguments for tool 'ask_user': questions -> 3 -> " +
          'options -> 0 -> description: String should have at most 200 characters'
        }
      />,
    )

    expect(container.textContent).not.toContain('Closed without an answer')
    expect(screen.getByText(/not asked/i)).toBeInTheDocument()
    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
  })

  it('labels an undeliverable ask (no tool call id) as never asked', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    const { container } = render(
      <AskUser
        toolCallId="call-1"
        args={JSON.stringify({ questions: QUESTION.questions })}
        result={
          'Your question could not be delivered (no tool call id). ' +
          'Continue with your best judgment.'
        }
      />,
    )

    expect(container.textContent).not.toContain('Closed without an answer')
    expect(screen.getByText(/not asked/i)).toBeInTheDocument()
    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
  })

  it('labels a restart-healed ask as interrupted, not closed without an answer', () => {
    useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })

    const { container } = render(
      <AskUser
        toolCallId="call-1"
        args={JSON.stringify({ questions: QUESTION.questions })}
        result="Tool execution was interrupted before a result could be recorded."
      />,
    )

    expect(container.textContent).not.toContain('Closed without an answer')
    expect(screen.getByText(/interrupted/i)).toBeInTheDocument()
    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
  })
})

/**
 * The card's own label has to track the same two states as its body — a
 * resolved question still headed "Needs you · a question" reads as an outstanding
 * request the user has to act on.
 */
describe('AskUser — card label', () => {
  it('asks for input while the question is open', () => {
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.getByText(/needs you · a question/i)).toBeInTheDocument()
  })

  it('stops asking for input once the question is answered', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: QUESTION.questions, answers: [['bun']], reason: null },
      },
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
    expect(screen.getByText(/your input/i)).toBeInTheDocument()
  })

  it('stops asking for input once the question is dismissed', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: QUESTION.questions, answers: null, reason: 'dismissed' },
      },
    })

    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
  })

  /**
   * The question opens as soon as it is asked, while the reply's other tool
   * calls still run: the form is there to answer, not a note to wait.
   */
  it('shows the form while the reply\'s other tool calls still run', () => {
    useAgentStore.setState({
      sessionRun: runOf(true),
      agentStreams: {
        lead: {
          status: 'working',
          blocks: [],
          currentBlocks: [
            { id: 'b-shell', type: 'tool', content: '', toolName: 'shell', toolCallId: 'call-shell', toolDone: false },
            { id: 'b-ask', type: 'tool', content: '', toolName: 'ask_user', toolCallId: 'call-1' },
          ],
        },
      } as unknown as ReturnType<typeof useAgentStore.getState>['agentStreams'],
    })

    render(<AskUser toolCallId="call-1" />)

    expect(screen.getByText('Needs you · a question')).toBeInTheDocument()
    // Sentence case, no tracked caps (step 6.4: one uppercase style is gone from the transcript).
    expect(screen.getByText('Needs you · a question').className).not.toContain('label-caps')
    expect(screen.getByRole('radio', { name: /pnpm/ })).toBeInTheDocument()
    expect(screen.queryByText('Asking…')).toBeNull()
    useAgentStore.setState({ sessionRun: runOf(false), agentStreams: {} })
  })

  /**
   * Between the call appearing and its question opening (a moment: the loop
   * asks before it runs the reply's other tool calls), nothing asks for
   * input yet. Only an open question does.
   */
  it('does not ask for input before the call\'s question has opened', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {},
      sessionRun: runOf(true),
      agentStreams: liveTurnWith('call-1'),
    })

    render(<AskUser toolCallId="call-1" />)

    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
    expect(screen.getByText('Asking…')).toBeInTheDocument()
    useAgentStore.setState({ sessionRun: runOf(false), agentStreams: {} })
  })

  /**
   * A call from an earlier turn whose outcome never reached this client (no
   * live result, nothing recorded) is closed: a later turn could only start
   * once it was. It must not read as waiting while that later turn runs.
   */
  it('does not ask for input for an earlier turn\'s unsettled call while a new turn runs', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {},
      sessionRun: runOf(true),
      agentStreams: liveTurnWith('call-other'),
    })

    render(<AskUser toolCallId="call-1" args={JSON.stringify({ questions: QUESTION.questions })} />)

    expect(screen.queryByText(/needs you · a question/i)).toBeNull()
    expect(screen.queryByText(/waiting for an answer/i)).toBeNull()
    expect(screen.getByText('Which package manager?')).toBeInTheDocument()
    useAgentStore.setState({ sessionRun: runOf(false), agentStreams: {} })
  })
})

/** Agent streams whose live turn holds one ``ask_user`` call. */
function liveTurnWith(toolCallId: string) {
  return {
    lead: {
      blocks: [],
      currentBlocks: [{ id: `b-${toolCallId}`, type: 'tool', content: '', toolName: 'ask_user', toolCallId }],
    },
  } as unknown as ReturnType<typeof useAgentStore.getState>['agentStreams']
}

/**
 * One thin frame, nothing bordered inside it, no icon before the title, and
 * content (answers, reasons) at 12px — 11px stays for meta and chips.
 */
describe('AskUser — frame and type', () => {
  const BORDER = /(?<![\w-:])border-[btlrxy](?![\w-])|(?<![\w-:])border(?![\w-])/g

  it('draws one frame around the open card and no icon before its label', () => {
    const { container } = render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    const frame = container.querySelector('[data-question-waiting]') as HTMLElement
    expect(frame.className).toContain('border-(--color-border-subtle)')
    // The transcript's one card token: rounded-sm, not rounded-md.
    for (const token of TRANSCRIPT_CARD.split(' ')) expect(frame.className.split(/\s+/)).toContain(token)
    expect(frame.className).not.toContain('rounded-md')
    // Only the frame carries a border class: not the header, the steps, the options or the footer.
    const inside = Array.from(frame.querySelectorAll('*')).filter((el) => (el.getAttribute('class') ?? '').match(BORDER))
    expect(inside.map((el) => el.tagName)).toEqual([])
    const label = screen.getByText('Needs you · a question')
    expect(label.querySelector('svg')).toBeNull()
    expect(label.previousElementSibling).toBeNull()
  })

  it('draws one frame around an answered card too', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: { 'call-1': { questions: QUESTION.questions, answers: [['bun']], reason: null } },
    })
    const { container } = render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    const frame = container.firstElementChild as HTMLElement
    expect(frame.className).toContain('border-(--color-border-subtle)')
    expect(Array.from(frame.querySelectorAll('*')).filter((el) => (el.getAttribute('class') ?? '').match(BORDER))).toEqual([])
  })

  it('reads the answers, the skipped marker and the closing reason at 12px', () => {
    useAgentStore.setState({
      questionCard: questionCardOf(null),
      resolvedQuestions: {
        'call-1': { questions: [...QUESTION.questions, { ...QUESTION.questions[0], question: 'And the registry?' }], answers: [['bun'], []], reason: null },
      },
    })
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)

    for (const text of ['Which package manager?', 'bun', 'Skipped']) {
      expect(screen.getByText(text).className).toContain('text-xs')
      expect(screen.getByText(text).className).not.toContain('text-meta')
    }
    cleanup()

    useAgentStore.setState({
      resolvedQuestions: { 'call-1': { questions: QUESTION.questions, answers: null, reason: 'dismissed' } },
    })
    render(<AskUser toolCallId="call-1" result={PLACEHOLDER} />)
    expect(screen.getByText('Dismissed').className).toContain('text-xs')
    expect(screen.getByText('Which package manager?').className).toContain('text-xs')
  })
})
