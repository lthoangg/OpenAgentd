/**
 * PlanReviewCard — the card of a ``plan`` call with ``submit: true`` in the transcript.
 *
 * The card says where the submitted revision stands, read from the plan,
 * and opens the plan; it never decides (Approve and Reply in chat live in
 * the Plan tab). Reviews from before keep their outcome in the persisted
 * result, which it still reads.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { ReactElement } from 'react'
import { cleanup, fireEvent, render as renderUi, screen, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { PlanReviewCard, planReviewFromResult } from '@/components/PlanReview/PlanReviewCard'
import { clearPlanReviewDrafts } from '@/components/PlanReview/plan-comments'
import { TRANSCRIPT_CARD } from '@/components/ui/panel-tokens'
import { resetPlanDecisionChoice } from '@/components/PlanReview/usePlanDecision'
import { resetPlanSurface, usePlanSurface } from '@/components/PlanReview/plan-surface'
import { APP_EVENTS } from '@/lib/app-events'
import { useAgentStore } from '@/stores/useAgentStore'
import type { SessionPlan } from '@/api/types'
import { runOf } from '@/stores/useAgentStore/run-state'

/** Kept so a card can render inside the app's providers. */
function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return renderUi(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

const SUBMITTED = 'Submitted plan revision 3 for review. Your turn ends here; the user\'s decision arrives as their next message.'
const PLACEHOLDER = 'Waiting for the user to answer. Do not continue until their reply arrives.'
const changesResult = (feedback: string) => `The user requested changes to plan revision 3:\n\n${feedback}\n\nAddress every point, update the plan with the \`plan\` tool, then submit it again with \`submit: true\`.`

const PLAN: SessionPlan = {
  content: '# Ship it\n\n1. Write the migration',
  updated_at: '2026-01-01T00:00:00Z',
  revision: 3,
  approved_revision: null,
  path: '/repo/project/.agents/plans/ship-it-0000abcd.md',
  workspace_path: '.agents/plans/ship-it-0000abcd.md',
  done_when: 'The endpoint answers and its tests pass.',
  review: { state: 'in_review', revision: 3 },
}

let calls: { url: string; body: unknown }[] = []
let plan: SessionPlan = PLAN

beforeEach(() => {
  calls = []
  plan = { ...PLAN }
  clearPlanReviewDrafts()
  resetPlanDecisionChoice()
  resetPlanSurface()
  useAgentStore.setState({ sessionId: 's-1', sessionRun: runOf(false) })
  globalThis.fetch = mock(async (input: unknown, rawInit?: unknown) => {
    const init = rawInit as RequestInit | undefined
    const url = String(input)
    if (url.includes('/approve')) calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.includes('/settings/goals')) return new Response(JSON.stringify({ max_turns: 50, keep_going_default: true }))
    if (url.includes('/goal')) return new Response(JSON.stringify({ goal: null }))
    return new Response(JSON.stringify({ plan }))
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  useAgentStore.setState({ sessionRun: runOf(false) })
})

describe('PlanReviewCard', () => {
  it('shrinks to one line while the submitted plan waits, in the shared words, since the decision is elsewhere', async () => {
    const opened = mock(() => {})
    window.addEventListener(APP_EVENTS.openPlan, opened)

    const { container } = render(<PlanReviewCard toolCallId="call-1" args='{"summary":"Adds the plan tab"}' result={SUBMITTED} done />)

    await waitFor(() => expect(container.querySelector('[data-question-waiting]')).not.toBeNull())
    const frame = container.querySelector('[data-question-waiting]') as HTMLElement
    // One row: the wait, with its revision, and Open plan while nothing else shows the plan.
    expect(frame.children).toHaveLength(1)
    expect(frame.textContent).toBe('Needs you · plan rev 3Open plan')
    expect(screen.queryByText('Adds the plan tab')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open plan' }))
    expect(opened).toHaveBeenCalledTimes(1)
    window.removeEventListener(APP_EVENTS.openPlan, opened)
  })

  it('drops its Open plan while the composer strip or the Plan tab shows the plan', async () => {
    usePlanSurface.setState({ links: 1 })
    const { container } = render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    await waitFor(() => expect(container.textContent).toBe('Needs you · plan rev 3'))
    expect(screen.queryByRole('button', { name: 'Open plan' })).toBeNull()
    act(() => usePlanSurface.setState({ links: 0, tabShown: true }))
    expect(container.textContent).toBe('Needs you · plan rev 3')
  })

  it('says it was submitted while the agent works on the reply', async () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    const { container } = render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    await waitFor(() => expect(screen.getByText('Submitted for review')).toBeTruthy())
    expect(container.querySelector('[data-question-waiting]')).toBeNull()
  })

  // While the review waits, the stored result is the question placeholder
  // (`create_pending_question_with`); the card read it as a closed review.
  it('waits on the plan in review while its stored result is the placeholder', async () => {
    const { container } = render(<PlanReviewCard toolCallId="call-1" result={PLACEHOLDER} done />)
    await waitFor(() => expect(container.textContent).toBe('Needs you · plan rev 3Open plan'))
    expect(screen.queryByText('Closed without a review')).toBeNull()
  })

  it('says a placeholder review closed once the plan is no longer in review', async () => {
    plan = { ...PLAN, review: { state: 'drafting', revision: null } }
    render(<PlanReviewCard toolCallId="call-1" result={PLACEHOLDER} done />)
    await waitFor(() => expect(screen.getByText('Closed without a review')).toBeTruthy())
  })

  // Comments were sent while this client still held the placeholder result.
  it('reads a placeholder whose revision was sent back as changes requested', async () => {
    plan = { ...PLAN, review: { state: 'changes_requested', revision: 3 } }
    render(<PlanReviewCard toolCallId="call-1" result={PLACEHOLDER} done />)
    await waitFor(() => expect(screen.getByText('Changes requested')).toBeTruthy())
  })

  it('never reads a plan still loading as a closed review', () => {
    const sentBack = 'Not approved: the user sent comments on plan revision 3, which follow as a message. Revise the plan and submit it again.'
    const { unmount } = render(<PlanReviewCard toolCallId="call-1" result={sentBack} done />)
    expect(screen.queryByText('Closed without a review')).toBeNull()
    unmount()
    render(<PlanReviewCard toolCallId="call-1" result={PLACEHOLDER} done />)
    expect(screen.queryByText('Closed without a review')).toBeNull()
  })

  // The results the backend writes now (`plan::decision`), each after the
  // line a call that also wrote the plan reports first.
  const SAVED = 'Plan saved as revision 3 (10 lines) at .agents/plans/ship-it-0000abcd.md.\n'

  it('reads an approval after the saved line', async () => {
    plan = { ...PLAN, approved_revision: 3, review: { state: 'approved', revision: 3 } }
    render(<PlanReviewCard toolCallId="call-1" result={`${SAVED}The user approved plan revision 3. Their approval follows as a message.`} done />)
    await waitFor(() => expect(screen.getByText('Approved')).toBeTruthy())
  })

  it('reads comments that sent the revision back from the plan, then a newer revision as revised since', async () => {
    const sentBack = `${SAVED}Not approved: the user sent comments on plan revision 3, which follow as a message. Revise the plan and submit it again.`
    plan = { ...PLAN, review: { state: 'changes_requested', revision: 3 } }
    const { unmount } = render(<PlanReviewCard toolCallId="call-1" result={sentBack} done />)
    await waitFor(() => expect(screen.getByText('Changes requested')).toBeTruthy())
    unmount()
    // Revision 4 is up for review now: this card is not the one waiting.
    plan = { ...PLAN, revision: 4, review: { state: 'in_review', revision: 4 } }
    render(<PlanReviewCard toolCallId="call-1" result={sentBack} done />)
    await waitFor(() => expect(screen.getByText('Revised since')).toBeTruthy())
    expect(screen.queryByText(/^Needs you/)).toBeNull()
  })

  it('reads a review closed by a message or by Stop', () => {
    const { unmount } = render(<PlanReviewCard toolCallId="call-1" result={`${SAVED}Not approved: the user wrote a message instead of deciding, so plan revision 3 is a draft again. Answer their message; submit the plan again before you implement it.`} done />)
    expect(screen.getByText('Superseded by your next message')).toBeTruthy()
    unmount()
    render(<PlanReviewCard toolCallId="call-1" result="Not approved: the user stopped the review, so plan revision 3 is a draft again." done />)
    expect(screen.getByText('Dismissed')).toBeTruthy()
  })

  it('shows the approval of its revision', async () => {
    plan = { ...PLAN, approved_revision: 3, review: { state: 'approved', revision: 3 } }
    render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    await waitFor(() => expect(screen.getByText('Approved')).toBeTruthy())
    expect(screen.getByText('rev 3')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open plan' })).toBeTruthy()
  })

  it('shows its revision sent back, and a newer one as revised since', async () => {
    plan = { ...PLAN, review: { state: 'changes_requested', revision: 3 } }
    const { unmount } = render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    await waitFor(() => expect(screen.getByText('Changes requested')).toBeTruthy())
    unmount()
    plan = { ...PLAN, revision: 4, review: { state: 'drafting', revision: null } }
    render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    await waitFor(() => expect(screen.getByText('Revised since')).toBeTruthy())
  })

  it('never shows the text written for the model', async () => {
    const { container } = render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    await waitFor(() => expect(container.textContent).toContain('Needs you'))
    expect(container.textContent).not.toContain('Your turn ends here')
  })

  it('reads the outcome of a review from before, from the persisted result', () => {
    render(
      <PlanReviewCard
        toolCallId="call-1"
        result={'The user requested changes to plan revision 2:\n\nAdd a rollback step.\n\nYou are still in Plan mode. Address every point.'}
        done
      />,
    )

    expect(screen.getByText('Changes requested')).toBeTruthy()
    expect(screen.getByText('Add a rollback step.')).toBeTruthy()
    expect(screen.getByText('rev 2')).toBeTruthy()
  })

  it('shows each requested change under the passage it is about', () => {
    const feedback =
      '**Comment 1**\n> Write the migration\n\nMake it reversible.\n\n' +
      '**Comment 2**\n> Wire the endpoint\n\nAdd a test.\n\n' +
      '**Overall**\nOtherwise fine.'
    const { container } = render(<PlanReviewCard toolCallId="call-1" result={changesResult(feedback)} done />)

    expect(screen.getByText('Changes requested · 2 comments')).toBeTruthy()
    expect(screen.getByText('Write the migration')).toBeTruthy()
    expect(screen.getByText('Make it reversible.')).toBeTruthy()
    expect(screen.getByText('Otherwise fine.')).toBeTruthy()
    // No raw Markdown on the card.
    expect(container.textContent).not.toContain('**')
    expect(container.textContent).not.toContain('> ')
  })

  it('counts comments beyond the first three', () => {
    const feedback = [1, 2, 3, 4, 5].map((n) => `**Comment ${n}**\n> Step ${n}\n\nFix ${n}.`).join('\n\n')
    render(<PlanReviewCard toolCallId="call-1" result={changesResult(feedback)} done />)

    expect(screen.getByText('Fix 3.')).toBeTruthy()
    expect(screen.queryByText('Fix 4.')).toBeNull()
    expect(screen.getByText('+2 more comments')).toBeTruthy()
  })

  it('reads the earlier quote-then-comment feedback as a comment', () => {
    render(
      <PlanReviewCard
        toolCallId="call-1"
        result={'The user requested changes to plan revision 1:\n\n> Adding CLI parsing.\n\nKeep this.\n\nYou are still in Plan mode. Address every point.'}
        done
      />,
    )

    expect(screen.getByText('Changes requested · 1 comment')).toBeTruthy()
    expect(screen.getByText('Adding CLI parsing.')).toBeTruthy()
    expect(screen.getByText('Keep this.')).toBeTruthy()
  })

  it('shows a submit the loop deferred, with no plan to open', () => {
    render(
      <PlanReviewCard
        toolCallId="call-1"
        result={'Not submitted: this response also asks the user a question. Call plan with submit: true after they answer.\nPlan saved as revision 1 (2 lines) at .agents/plans/p.md.'}
        done
      />,
    )

    expect(screen.getByText('Not submitted · the agent asked a question first')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows a submit a scheduled run saved without a review', () => {
    render(
      <PlanReviewCard
        toolCallId="call-1"
        result={'Not submitted for review: a scheduled task started this turn, so nobody is there to review it. Decide on your own and explain your choices in your final reply.\nPlan saved as revision 1 (1 line) at .agents/plans/p.md.'}
        done
      />,
    )

    expect(screen.getByText('Not submitted · an automation started this turn')).toBeTruthy()
  })

  it('shows a failed submit', () => {
    render(<PlanReviewCard toolCallId="call-1" result="Error: plan submission is only available in Plan mode." done />)
    expect(screen.getByText('Not submitted · plan submission is only available in Plan mode.')).toBeTruthy()
  })

  it('shows the plan being submitted while the call streams', () => {
    render(<PlanReviewCard toolCallId="call-1" args='{"summ' />)
    expect(screen.getByText('Submitting plan…')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

})

describe('PlanReviewCard — no decision in the chat', () => {
  it('offers only Open plan on the waiting card: Approve and Reply in chat live in the Plan tab', async () => {
    render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    await waitFor(() => expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Open plan']))
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull()
    expect(calls).toHaveLength(0)
  })
})

describe('PlanReviewCard — look', () => {
  const BORDER = /(?<![\w-:])border-[btlrxy](?![\w-])|(?<![\w-:])border(?![\w-])/

  it('has no icon before the title and one thin frame with nothing bordered inside', () => {
    const { container } = render(<PlanReviewCard toolCallId="call-1" result="The user approved plan revision 1." done />)

    const frame = container.firstElementChild as HTMLElement
    expect(frame.className).toContain('border-(--color-border-subtle)')
    // The transcript's one card token: rounded-control, not rounded-md.
    for (const token of TRANSCRIPT_CARD.split(' ')) expect(frame.className.split(/\s+/)).toContain(token)
    expect(frame.className).not.toContain('rounded-md')
    expect(Array.from(frame.querySelectorAll('*')).filter((el) => BORDER.test(el.getAttribute('class') ?? '')).map((el) => el.tagName)).toEqual([])
    const title = screen.getByText('Plan review')
    expect(title.querySelector('svg')).toBeNull()
    expect(title.previousElementSibling).toBeNull()
    // Sentence case, no tracked caps (step 6.4).
    expect(title.className).not.toContain('label-caps')
  })

  it('reads the requested changes, the state and the summary at 12px', () => {
    const feedback = '**Comment 1**\n> Write the migration\n\nMake it reversible.\n\n**Overall**\nOtherwise fine.'
    render(<PlanReviewCard toolCallId="call-1" args='{"summary":"Adds the plan tab"}' result={changesResult(feedback)} done />)

    for (const text of ['Write the migration', 'Make it reversible.', 'Otherwise fine.', 'Adds the plan tab']) {
      expect(screen.getByText(text).className).toContain('text-xs')
      expect(screen.getByText(text).className).not.toContain('text-meta')
    }
    expect(screen.getByText('Changes requested · 1 comment').className).toContain('text-xs')
  })
})

describe('planReviewFromResult', () => {
  it('reads an approval that carries the user edits made during review', () => {
    const result =
      'The user edited the plan during review; this is revision 4, saved at .agents/plans/a.md:\n\n<plan>\n# A\n</plan>\n\n' +
      'The user approved plan revision 4. The session is now in Code mode with full tool access.'
    expect(planReviewFromResult(result)).toEqual({ kind: 'approved' })
  })

  it('reads an approval in code mode', () => {
    const result =
      'The user approved plan revision 2. Implement the plan in `.agents/plans/ship-it.md` from its first step, in order, verifying each step before the next.'
    expect(planReviewFromResult(result)).toEqual({ kind: 'approved' })
  })

  it('reads a change request in code mode, before and after the tools merged', () => {
    const result =
      'The user requested changes to plan revision 2:\n\nDrop step 2.\n\nAddress every point, update the plan with the `plan` tool, then submit it again.'
    expect(planReviewFromResult(result)).toEqual({
      kind: 'changes',
      feedback: 'Drop step 2.',
    })
    const merged =
      'The user requested changes to plan revision 2:\n\nDrop step 2.\n\nAddress every point, update the plan with the `plan` tool, then submit it again with `submit: true`.'
    expect(planReviewFromResult(merged)).toEqual({ kind: 'changes', feedback: 'Drop step 2.' })
  })

  it('reads a change request without feedback', () => {
    expect(planReviewFromResult('The user requested changes to plan revision 1 without saying what to change.')).toEqual({
      kind: 'changes',
      feedback: null,
    })
  })

  it('reads dismissed, merged and expired closings', () => {
    expect(planReviewFromResult('Question(s) being dismissed.')).toEqual({ kind: 'closed', reason: 'dismissed' })
    expect(planReviewFromResult('Merged into your later plan submission in this response.')).toEqual({ kind: 'merged' })
    expect(planReviewFromResult('Merged into your later plan submission in this response.\nPlan saved as revision 1 (1 line) at p.md.')).toEqual({
      kind: 'merged',
    })
    expect(planReviewFromResult('This question is no longer relevant and was discarded.')).toEqual({ kind: 'closed', reason: 'expired' })
  })
})
