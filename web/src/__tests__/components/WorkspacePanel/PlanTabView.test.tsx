/**
 * PlanTabView — the session plan tab in the review dock.
 *
 * The footer shows while the plan's current revision is not approved:
 * Approve posts ``/plan/approve`` with that revision (it waits while the
 * agent works), and Reply in chat moves the comments (anchored to the
 * passages they are about) to the chat composer, where the user sends them
 * as a normal message. Edits go through the PUT route
 * with the revision the editor opened, so a plan that moved on underneath is a
 * conflict, not an overwrite.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { PlanTabView, UNSENT_COMMENTS_HINT } from '@/components/WorkspacePanel/PlanTabView'
import { planApprovalKeysHint } from '@/components/PlanReview/PlanApproveButtons'
import { getPlatform } from '@/hooks/use-platform'
import { clearQuestionDrafts } from '@/components/AskUser/draft-cache'
import { clearPlanReviewDrafts, readPlanReviewDraft, writePlanReviewDraft } from '@/components/PlanReview/plan-comments'
import type { PlanCommentsHandoff } from '@/components/PlanReview/plan-comments-block'
import { usePlanCommentsInChat } from '@/components/PlanReview/plan-comments-in-chat'
import { resetPlanDecisionChoice } from '@/components/PlanReview/usePlanDecision'
import { resetPlanSurface, usePlanSurface } from '@/components/PlanReview/plan-surface'
import { usePlanChangesView } from '@/components/PlanReview/plan-revisions'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { useAgentStore } from '@/stores/useAgentStore'
import { useToastStore } from '@/stores/useToastStore'
import type { ContentBlock, SessionGoal, SessionPlan } from '@/api/types'
import { questionCardOf } from '@/stores/useAgentStore/question-state'
import { runOf } from '@/stores/useAgentStore/run-state'

const PLAN: SessionPlan = {
  content: '# Ship it\n\n1. Write the migration\n2. Wire the endpoint',
  updated_at: '2026-01-01T00:00:00Z',
  revision: 2,
  approved_revision: null,
  path: '/repo/project/.agents/plans/ship-it-0000abcd.md',
  workspace_path: '.agents/plans/ship-it-0000abcd.md',
  review: { state: 'in_review', revision: 2 },
}

const STARTED_GOAL: SessionGoal = {
  id: 'g1', session_id: 's-1', objective: 'The endpoint answers and its tests pass.', status: 'active', pause_reason: null, detail: null,
  max_turns: 50, turns_used: 0, tokens_used: 0, active_seconds: 0, rejected_claims: 0,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ended_at: null,
}

interface FetchCall {
  url: string
  method: string
  body: unknown
}

let calls: FetchCall[] = []
let putStatus = 200
let goalSettings: Record<string, unknown> = {}
const markTurnResuming = mock(() => {})

beforeEach(() => {
  calls = []
  putStatus = 200
  goalSettings = { max_turns: 50, default_max_turns: 50, allow_questions: true, keep_going_default: false }
  markTurnResuming.mockClear()
  clearQuestionDrafts()
  clearPlanReviewDrafts()
  resetPlanDecisionChoice()
  usePlanChangesView.setState({ bySession: {} })
  usePlanCommentsInChat.setState({ block: null })
  useToastStore.setState({ toasts: [] })
  useAgentStore.setState({ sessionId: 's-1', questionCard: questionCardOf(null), resolvedQuestions: {}, markTurnResuming, sessionRun: runOf(false) })
  globalThis.fetch = mock(async (input: unknown, rawInit?: unknown) => {
    const init = rawInit as RequestInit | undefined
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.endsWith('/plan/revisions')) {
      return new Response(JSON.stringify({ current: 2, revisions: [{ revision: 1, author: 'agent', at: PLAN.updated_at, submitted: true, approved: false }, { revision: 2, author: 'agent', at: PLAN.updated_at, submitted: true, approved: false }] }))
    }
    if (url.endsWith('/plan/revisions/1')) return new Response(JSON.stringify({ revision: 1, content: '# Ship it\n\n1. Write the migration' }))
    if (url.includes('/plan/approve')) return new Response(JSON.stringify({ status: 'accepted', message_id: 'm-1' }), { status: 202 })
    if (url.includes('/settings/goals')) return new Response(JSON.stringify(goalSettings))
    if (method === 'POST' && url.endsWith('/goal')) return new Response(JSON.stringify(STARTED_GOAL), { status: 201 })
    if (url.includes('/goal')) return new Response(JSON.stringify({ goal: null }))
    if (method === 'PUT' && url.includes('/plan')) {
      if (putStatus !== 200) {
        return new Response(JSON.stringify({ detail: 'The plan changed since you opened it.' }), { status: putStatus })
      }
      const body = JSON.parse(String(init?.body)) as { content: string }
      return new Response(JSON.stringify({ plan: { ...PLAN, content: body.content, revision: 3 } }))
    }
    return new Response(JSON.stringify({ plan: PLAN }))
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  resetPlanSurface()
  _resetKeyboardForTests()
  useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {}, leadName: null, agentStreams: {} })
})

/** Put the lead's ``plan`` call in the current turn, as the stream builds it. */
function setPlanCall(args: string, extra: Partial<ContentBlock> = {}) {
  const block: ContentBlock = { id: 'call-plan', type: 'tool', content: '', toolName: 'plan', toolCallId: 'call-plan', toolArgs: args, toolDone: false, ...extra }
  act(() => {
    useAgentStore.setState({
      leadName: 'lead',
      agentStreams: { lead: { currentBlocks: [block] } } as never,
    })
  })
}

function renderTab(props: Partial<React.ComponentProps<typeof PlanTabView>> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <PlanTabView plan={PLAN} sessionId="s-1" onSendPlanComments={sendPlanComments} {...props} />
    </QueryClientProvider>,
  )
}

const sendPlanComments = mock((..._args: unknown[]) => {})
beforeEach(() => sendPlanComments.mockClear())

function handoffs(): PlanCommentsHandoff[] {
  return sendPlanComments.mock.calls.map(([handoff]) => handoff as PlanCommentsHandoff)
}

function selectText(node: Node) {
  act(() => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}

function planItem(container: HTMLElement, text: string): HTMLElement {
  return Array.from(container.querySelectorAll('li')).find((li) => li.textContent === text)!
}

/** Select a plan passage, open the composer and add a comment on it. */
function comment(container: HTMLElement, passage: string, text: string) {
  selectText(planItem(container, passage))
  fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
  fireEvent.change(screen.getByLabelText('Comment'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
}

function answerCalls() {
  return calls.filter((call) => call.url.includes('/sessions/s-1/plan/approve'))
}

describe('PlanTabView', () => {
  it('explains where the plan comes from when there is none', () => {
    renderTab({ plan: null })
    expect(screen.getByText('No plan yet')).toBeTruthy()
    expect(screen.getByText(/Ask the agent for a plan and it appears here/)).toBeTruthy()
  })

  it('renders the plan with its status and revision, and no review footer once approved', () => {
    renderTab({ plan: { ...PLAN, approved_revision: 2, review: { state: 'approved', revision: 2 } } })
    expect(screen.getByText('Write the migration')).toBeTruthy()
    expect(screen.getByText('Approved')).toBeTruthy()
    expect(screen.getByText('rev 2')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByLabelText('Feedback on the plan')).toBeNull()
  })

  it('opens where it was left after the dock showed another tab', async () => {
    const scroller = (root: HTMLElement) => root.querySelector('.overflow-y-auto') as HTMLElement
    const first = renderTab()
    act(() => {
      scroller(first.container).scrollTop = 360
      scroller(first.container).dispatchEvent(new Event('scroll'))
    })
    // Another tab: the dock unmounts the plan view.
    first.unmount()

    const again = renderTab()
    await waitFor(() => expect(scroller(again.container).scrollTop).toBe(360))
  })

  it('keeps a reading column that a maximized dock widens without going full width', () => {
    const { container } = renderTab()
    const body = container.querySelector('.mx-auto')!
    expect(body.className).toContain('max-w-3xl')
    // index.css: under [data-dock-maximized], prose keeps 88ch and wide blocks get a capped band.
    expect(body.className).toContain('oa-reading')
    expect(body.className).not.toContain('max-w-none')
  })

  it('renders tables and code as direct children of the prose, where the wide band applies', () => {
    const content = '# Wide\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1\n```\n'
    const { container } = renderTab({ plan: { ...PLAN, content } })
    // index.css selects `.oa-reading .oa-prose > :is([data-slot=code-block], .oa-table-container)`.
    expect(container.querySelector('.oa-reading .oa-prose > .oa-table-container')).not.toBeNull()
    expect(container.querySelector('.oa-reading .oa-prose > [data-slot="code-block"]')).not.toBeNull()
  })

  it('shows the review footer while a plan review is open', () => {
    renderTab()
    // The same words as the composer's strip and the transcript: Needs you.
    expect(screen.getByText('Needs you')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reply in chat' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reply in chat' }).getAttribute('data-variant')).toBe('quiet')
    // How to comment (selecting text is the only way in), then the keys that
    // answer: they are the plan's, so the tab says them.
    expect(screen.getByText(`Select plan text to comment, or reply in chat · ${planApprovalKeysHint(getPlatform().os, { canKeepGoing: false, onlyKeepGoing: false })}`)).toBeTruthy()
    // Feedback is written in the chat composer: no box of its own.
    expect(screen.queryByLabelText('Feedback on the plan')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('keeps the review footer in the plan column while its band runs the dock width', () => {
    const { container } = renderTab()
    const band = container.querySelector('[data-plan-review-footer]') as HTMLElement
    // index.css: `.oa-review-column` is the column's 46rem, 88ch in a maximized dock.
    const column = band.firstElementChild as HTMLElement
    expect(column.className).toContain('oa-review-column')
    for (const control of [
      screen.getByRole('button', { name: 'Reply in chat' }),
      screen.getByRole('button', { name: 'Approve' }),
    ]) {
      expect(column.contains(control)).toBe(true)
    }
  })

  describe('the keys that answer', () => {
    // The platform's own modifier: ⌘ on macOS, Ctrl elsewhere.
    const mod = ['macos', 'ios'].includes(getPlatform().os) ? { metaKey: true } : { ctrlKey: true }
    const approveKey = (target: Element | Window = window) => fireEvent.keyDown(target, { key: 'Enter', ...mod })

    it('approves with ⌘↵ from inside the tab', async () => {
      usePlanSurface.setState({ tabShown: true })
      renderTab()
      approveKey(screen.getByRole('button', { name: 'Approve' }))
      await waitFor(() => expect(answerCalls()).toHaveLength(1))
      expect(answerCalls()[0]?.body).toEqual({ revision: 2 })
    })

    it('approves with ⌘↵ while focus is nowhere in particular and the tab is on screen', async () => {
      usePlanSurface.setState({ tabShown: true })
      renderTab()
      approveKey(document.body)
      await waitFor(() => expect(answerCalls()).toHaveLength(1))
    })

    it('leaves ⌘↵ to the chat box: typing a reply there never approves', async () => {
      usePlanSurface.setState({ tabShown: true })
      renderTab()
      const box = document.body.appendChild(document.createElement('textarea'))
      try {
        box.focus()
        approveKey(box)
        await new Promise((r) => setTimeout(r, 20))
        expect(answerCalls()).toHaveLength(0)
      } finally {
        box.remove()
      }
    })

    it('answers nothing while the tab is not on screen', async () => {
      renderTab()
      approveKey(document.body)
      await new Promise((r) => setTimeout(r, 20))
      expect(answerCalls()).toHaveLength(0)
    })
  })

  it('offers Approve for a plan the agent has not submitted, without saying it needs you', () => {
    renderTab({ plan: { ...PLAN, review: { state: 'drafting', revision: null } } })
    expect(screen.getByText('Draft')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
  })

  it('holds Approve while the agent works, and says why', () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    renderTab()
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('The agent is working. Approve once it stops')).toBeTruthy()
    useAgentStore.setState({ sessionRun: runOf(false) })
  })

  it('answers Approve and marks the turn as resuming', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))

    await waitFor(() => expect(answerCalls()).toHaveLength(1))
    expect(answerCalls()[0]?.body).toEqual({ revision: 2 })
    await waitFor(() => expect(markTurnResuming).toHaveBeenCalledTimes(1))
  })

  it('with no comments, Reply in chat only takes the user to the chat box and answers nothing', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Reply in chat' }))

    expect(handoffs()).toEqual([{ block: null, text: '' }])
    expect(answerCalls()).toHaveLength(0)
  })

  it('offers Reply in chat only where there is a chat to reply in', () => {
    renderTab({ onSendPlanComments: undefined })
    expect((screen.getByRole('button', { name: 'Reply in chat' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('disables Approve while plan comments wait unsent in the chat box', () => {
    renderTab()
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(false)
    act(() => {
      usePlanCommentsInChat.setState({ block: { path: null, revision: 2, comments: [{ quote: 'Write the migration', text: 'Reversible' }] } })
    })
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(UNSENT_COMMENTS_HINT)).toBeTruthy()
    act(() => {
      usePlanCommentsInChat.setState({ block: null })
    })
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('disables Approve while the plan has unsaved edits', () => {
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }))
    fireEvent.change(screen.getByLabelText('Plan Markdown'), { target: { value: `${PLAN.content}\n3. Test it` } })

    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Save or cancel your edits first')).toBeTruthy()
  })

  it('comments on a selected passage and lists the comment under it', () => {
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))

    const composer = screen.getByRole('group', { name: 'New comment' })
    expect(composer.textContent).toContain('Write the migration')
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Make it reversible.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))

    expect(screen.queryByRole('group', { name: 'New comment' })).toBeNull()
    const list = screen.getByRole('list', { name: 'Comments on the plan' })
    expect(list.textContent).toContain('Write the migration')
    expect(list.textContent).toContain('Make it reversible.')
  })

  it('moves every comment, a half-written one too, to the chat box and empties the draft', () => {
    const { container } = renderTab()
    comment(container, 'Write the migration', 'Make it reversible.')
    selectText(planItem(container, 'Wire the endpoint'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: '  Add a test.  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reply in chat (2)' }))

    expect(handoffs()).toEqual([{
      block: {
        path: '.agents/plans/ship-it-0000abcd.md',
        revision: 2,
        comments: [
          { quote: 'Write the migration', text: 'Make it reversible.' },
          { quote: 'Wire the endpoint', text: 'Add a test.' },
        ],
      },
      text: '',
    }])
    // Nothing is answered here: the message sent from the chat closes the review.
    expect(answerCalls()).toHaveLength(0)
    expect(screen.queryByRole('list', { name: 'Comments on the plan' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'New comment' })).toBeNull()
    expect(readPlanReviewDraft('plan:s-1').comments).toEqual([])
    expect(screen.getByRole('button', { name: 'Reply in chat' })).toBeTruthy()
  })

  it('removes a comment', () => {
    const { container } = renderTab()
    comment(container, 'Write the migration', 'Make it reversible.')
    fireEvent.click(screen.getByRole('button', { name: 'Remove comment 1' }))

    expect(screen.queryByRole('list', { name: 'Comments on the plan' })).toBeNull()
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('has one owner for the half-written comment, the review draft: a change made there shows here', () => {
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'typed here' } })
    expect(readPlanReviewDraft('plan:s-1').composer).toEqual({ quote: 'Write the migration', text: 'typed here' })

    // Another writer of the same record (a restore, the transcript card).
    act(() => {
      writePlanReviewDraft('plan:s-1', { ...readPlanReviewDraft('plan:s-1'), composer: { quote: 'Write the migration', text: 'changed in the draft' } })
    })
    expect((screen.getByLabelText('Comment') as HTMLTextAreaElement).value).toBe('changed in the draft')

    // Dropped from the record, the box closes.
    act(() => {
      writePlanReviewDraft('plan:s-1', { ...readPlanReviewDraft('plan:s-1'), composer: null })
    })
    expect(screen.queryByRole('group', { name: 'New comment' })).toBeNull()
  })

  it('disables Approve while there are comments, or one is still being written', () => {
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Half a thought' } })
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Add or cancel your comment first')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(UNSENT_COMMENTS_HINT)).toBeTruthy()
  })

  it('cancels a comment with Escape', () => {
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.keyDown(screen.getByLabelText('Comment'), { key: 'Escape' })

    expect(screen.queryByRole('group', { name: 'New comment' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Comments on the plan' })).toBeNull()
  })

  it('keeps the comments when the tab remounts during the review', () => {
    const first = renderTab()
    comment(first.container, 'Write the migration', 'Make it reversible.')
    first.unmount()

    renderTab()
    expect(screen.getByRole('list', { name: 'Comments on the plan' }).textContent).toContain('Make it reversible.')
  })

  it('offers no Comment on an approved plan', () => {
    const { container } = renderTab({ plan: { ...PLAN, approved_revision: 2 } })
    selectText(container.querySelector('li')!)
    expect(screen.queryByRole('button', { name: 'Comment on selection' })).toBeNull()
  })

  it('saves an edit with the revision the editor opened', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }))
    fireEvent.change(screen.getByLabelText('Plan Markdown'), { target: { value: '# Ship it\n\n1. Only this' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true))
    const put = calls.find((call) => call.method === 'PUT')!
    expect(put.url).toContain('/agent/sessions/s-1/plan')
    expect(put.body).toEqual({ content: '# Ship it\n\n1. Only this', base_revision: 2 })
    await waitFor(() => expect(screen.queryByLabelText('Plan Markdown')).toBeNull())
  })

  it('keeps the draft and warns when the plan changed underneath the editor', async () => {
    putStatus = 409
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }))
    fireEvent.change(screen.getByLabelText('Plan Markdown'), { target: { value: 'My edit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1))
    expect(useToastStore.getState().toasts[0]?.title).toBe('The plan changed while you were editing')
    expect((screen.getByLabelText('Plan Markdown') as HTMLTextAreaElement).value).toBe('My edit')
  })

  it('offers Open file only for a plan in the workspace', () => {
    const onOpenFile = mock(() => {})
    const view = renderTab({ onOpenFile })
    fireEvent.click(screen.getByRole('button', { name: 'Open file' }))
    expect(onOpenFile).toHaveBeenCalledWith('.agents/plans/ship-it-0000abcd.md')
    view.unmount()

    renderTab({ onOpenFile, plan: { ...PLAN, workspace_path: null, path: '/data/sessions/s-1/plan.md' } })
    expect(screen.queryByRole('button', { name: 'Open file' })).toBeNull()
  })

  it('asks before clearing the plan, and clears it on confirm', async () => {
    const onClearPlan = mock(() => {})
    renderTab({ onClearPlan })
    fireEvent.click(screen.getByRole('button', { name: 'Clear plan…' }))

    expect(await screen.findByText('Clear this plan?')).toBeTruthy()
    expect(onClearPlan).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Clear plan' }))
    await waitFor(() => expect(onClearPlan).toHaveBeenCalledTimes(1))
  })

})

describe('PlanTabView — Run as goal', () => {
  const APPROVED: SessionPlan = { ...PLAN, approved_revision: 2, review: { state: 'approved', revision: 2 }, done_when: 'The endpoint answers and its tests pass.' }

  it('starts a goal from an approved plan that has a Done when', async () => {
    renderTab({ plan: APPROVED })
    fireEvent.click(await screen.findByRole('button', { name: 'Run as goal' }))

    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/goal'))).toBe(true))
    expect(calls.find((call) => call.method === 'POST' && call.url.endsWith('/goal'))?.body).toEqual({})
    // Once the goal runs, the button is gone and the status line says so.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Run as goal' })).toBeNull())
  })

  it('is offered only for an approved plan with a Done when and no review open', () => {
    renderTab({ plan: { ...APPROVED, done_when: null } })
    expect(screen.queryByRole('button', { name: 'Run as goal' })).toBeNull()
    cleanup()

    renderTab({ plan: { ...APPROVED, approved_revision: null } })
    expect(screen.queryByRole('button', { name: 'Run as goal' })).toBeNull()
    cleanup()

    // Edited since approval: it needs a new review first.
    renderTab({ plan: { ...APPROVED, revision: 3 } })
    expect(screen.queryByRole('button', { name: 'Run as goal' })).toBeNull()
  })
})

describe('PlanTabView — Approve and Approve and keep going', () => {
  const WITH_DONE_WHEN: SessionPlan = { ...PLAN, done_when: 'The endpoint answers and its tests pass.' }
  const deckNames = () => Array.from(
    (screen.getByRole('button', { name: 'Approve' }).closest('[data-review-deck]') as HTMLElement).querySelectorAll('button'),
    (button) => button.getAttribute('aria-label') ?? button.textContent,
  )

  it('offers Approve alone, and says so, when the plan has no Done when', async () => {
    renderTab()
    await waitFor(() => expect(calls.some((call) => call.url.includes('/settings/goals'))).toBe(true))
    expect(deckNames()).toEqual(['Reply in chat', 'Approve'])
    expect(screen.queryByLabelText('Turns for this goal')).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Keep going until done' })).toBeNull()
  })

  it('reads Approve, then Approve and keep going with the turns behind its ⌄, once', async () => {
    goalSettings = { ...goalSettings, max_turns: 30 }
    renderTab({ plan: WITH_DONE_WHEN })
    await screen.findByRole('button', { name: 'Approve and keep going (30 turns)' })
    expect(deckNames()).toEqual(['Reply in chat', 'Approve', 'Approve and keep going (30 turns)', 'Change turns'])
    // No turns field beside the button: the count shows once, on it.
    expect(screen.queryByLabelText('Turns for this goal')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Change turns' }))
    expect(((await screen.findByLabelText('Turns for this goal')) as HTMLInputElement).value).toBe('30')
  })

  it('offers only Approve and keep going when Settings say to keep going', async () => {
    goalSettings = { ...goalSettings, keep_going_default: true, max_turns: 30 }
    renderTab({ plan: WITH_DONE_WHEN })
    const keepGoing = await screen.findByRole('button', { name: 'Approve and keep going (30 turns)' })
    await waitFor(() => expect(keepGoing.getAttribute('data-variant')).toBe('primary'))
    const deck = keepGoing.closest('[data-review-deck]') as HTMLElement
    expect(Array.from(deck.querySelectorAll('button'), (b) => b.getAttribute('aria-label') ?? b.textContent))
      .toEqual(['Reply in chat', 'Approve and keep going (30 turns)', 'Change turns'])
    expect(screen.getByText(/approves and keeps going/)).toBeTruthy()

    fireEvent.click(keepGoing)
    await waitFor(() => expect(answerCalls()).toHaveLength(1))
    expect(answerCalls()[0]?.body).toEqual({ revision: 2, keep_going: {} })
  })

  it('approves and keeps going with ⌘↵ when Settings say to keep going', async () => {
    goalSettings = { ...goalSettings, keep_going_default: true }
    usePlanSurface.setState({ tabShown: true })
    renderTab({ plan: WITH_DONE_WHEN })
    await screen.findByRole('button', { name: /^Approve and keep going/ })
    const mod = ['macos', 'ios'].includes(getPlatform().os) ? { metaKey: true } : { ctrlKey: true }
    fireEvent.keyDown(document.body, { key: 'Enter', ...mod })
    await waitFor(() => expect(answerCalls()).toHaveLength(1))
    expect(answerCalls()[0]?.body).toEqual({ revision: 2, keep_going: {} })
  })

  it('offers plain Approve without a Done when, even when Settings say to keep going', async () => {
    goalSettings = { ...goalSettings, keep_going_default: true }
    renderTab()
    await waitFor(() => expect(calls.some((call) => call.url.includes('/settings/goals'))).toBe(true))
    expect(deckNames()).toEqual(['Reply in chat', 'Approve'])
  })

  it('starts no goal with plain Approve', async () => {
    renderTab({ plan: WITH_DONE_WHEN })
    await screen.findByRole('button', { name: /^Approve and keep going/ })
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(answerCalls()).toHaveLength(1))
    expect(answerCalls()[0]?.body).toEqual({ revision: 2 })
  })

  it('sends turns changed right before Approve and keep going', async () => {
    renderTab({ plan: WITH_DONE_WHEN })
    fireEvent.click(await screen.findByRole('button', { name: 'Change turns' }))
    fireEvent.change(await screen.findByLabelText('Turns for this goal'), { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve and keep going (20 turns)' }))

    await waitFor(() => expect(answerCalls()).toHaveLength(1))
    expect(answerCalls()[0]?.body).toEqual({ revision: 2, keep_going: { max_turns: 20 } })
  })

  it('blocks only Approve and keep going on turns out of range', async () => {
    renderTab({ plan: WITH_DONE_WHEN })
    fireEvent.click(await screen.findByRole('button', { name: 'Change turns' }))
    fireEvent.change(await screen.findByLabelText('Turns for this goal'), { target: { value: '0' } })
    expect((screen.getByRole('button', { name: /^Approve and keep going/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

const VISUAL_PLAN: SessionPlan = {
  ...PLAN,
  content: [
    '# Ship it',
    '',
    'See the [mockup](.agents/plans/ship-it-0000abcd/mockup.html), the [notes](docs/notes.md),',
    'the [absolute mockup](/repo/project/.agents/plans/ship-it-0000abcd/b.html) and [the site](https://example.com).',
    '',
    '![Request flow](.agents/plans/ship-it-0000abcd/flow.svg)',
    '',
    '```md',
    '## Appendix (inside a fence, not the real one)',
    '```',
    '',
    '## Appendix',
    '',
    '### A. Files',
    '',
    '- Touch the migration file',
    '',
    '### B. Tests',
    '',
    '- Add a reversal test',
  ].join('\n'),
}

describe('PlanTabView — links, images and the Appendix', () => {
  beforeEach(() => localStorage.clear())

  it('opens HTML attachments in Preview and other workspace files as file tabs', () => {
    const onOpenFile = mock((..._args: unknown[]) => {})
    const onOpenPreview = mock((..._args: unknown[]) => {})
    renderTab({ plan: VISUAL_PLAN, onOpenFile, onOpenPreview, workspace: '/repo/project' })

    fireEvent.click(screen.getByRole('link', { name: 'mockup' }))
    fireEvent.click(screen.getByRole('link', { name: 'absolute mockup' }))
    fireEvent.click(screen.getByRole('link', { name: 'notes' }))
    expect(onOpenPreview.mock.calls.map(([path]) => path)).toEqual(['.agents/plans/ship-it-0000abcd/mockup.html', '.agents/plans/ship-it-0000abcd/b.html'])
    expect(onOpenFile.mock.calls.map(([path]) => path)).toEqual(['docs/notes.md'])
    expect(screen.getByRole('link', { name: 'the site' }).getAttribute('target')).toBe('_blank')
  })

  it('opens an HTML attachment as a file when previews are unavailable', () => {
    const onOpenFile = mock((..._args: unknown[]) => {})
    renderTab({ plan: VISUAL_PLAN, onOpenFile, workspace: '/repo/project' })
    fireEvent.click(screen.getByRole('link', { name: 'mockup' }))
    expect(onOpenFile.mock.calls.map(([path]) => path)).toEqual(['.agents/plans/ship-it-0000abcd/mockup.html'])
  })

  it('shows an SVG diagram inline through the media route', () => {
    renderTab({ plan: VISUAL_PLAN })
    const img = screen.getByRole('img', { name: 'Request flow' }) as HTMLImageElement
    expect(img.getAttribute('src')).toContain('/agent/s-1/media/.agents/plans/ship-it-0000abcd/flow.svg')
  })

  it('collapses the Appendix under the body and remembers when it is opened', () => {
    const { unmount } = renderTab({ plan: VISUAL_PLAN })
    const toggle = screen.getByRole('button', { name: /^Appendix/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('2 sections')
    const section = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(section.hidden).toBe(true)
    expect(section.textContent).toContain('Touch the migration file')
    // The fenced heading stays in the body as code.
    expect(section.textContent).not.toContain('inside a fence')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(section.hidden).toBe(false)

    unmount()
    renderTab({ plan: VISUAL_PLAN })
    expect(screen.getByRole('button', { name: /^Appendix/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('takes comments on Appendix text and opens the Appendix to show one', async () => {
    const { container } = renderTab({ plan: VISUAL_PLAN })
    const toggle = screen.getByRole('button', { name: /^Appendix/ })
    fireEvent.click(toggle)
    comment(container, 'Add a reversal test', 'Cover the down migration.')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'Add a reversal test' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Reply in chat (1)' }))
    expect(handoffs()[0]?.block?.comments).toEqual([{ quote: 'Add a reversal test', text: 'Cover the down migration.' }])
  })
})
describe('PlanTabView — no Comment action per block', () => {
  it('puts no Comment button on each heading, paragraph or list item; selecting text is how to comment', () => {
    const { container } = renderTab()

    expect(screen.queryAllByRole('button', { name: /^Comment on: / })).toEqual([])
    expect(container.querySelector('[data-plan-slot]')).toBeNull()
  })
})

describe('PlanTabView — one review draft for the tab and the card', () => {
  it('carries feedback left in a draft from the former feedback box into the chat box', () => {
    renderTab()

    act(() => {
      writePlanReviewDraft('plan:s-1', { comments: [], overall: 'Typed before the update.' })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Reply in chat' }))
    expect(handoffs()).toEqual([{ block: null, text: 'Typed before the update.' }])
    expect(readPlanReviewDraft('plan:s-1').overall).toBe('')
  })

  it('keeps its comments in the review draft, which others can add to', () => {
    const { container } = renderTab()
    comment(container, 'Write the migration', 'Make it reversible.')

    expect(readPlanReviewDraft('plan:s-1').comments.map((c) => c.text)).toEqual(['Make it reversible.'])
    // The chat chip's x puts comments back in the draft.
    act(() => {
      const draft = readPlanReviewDraft('plan:s-1')
      writePlanReviewDraft('plan:s-1', { ...draft, comments: [...draft.comments, { id: 'back-1', quote: 'Wire the endpoint', text: 'Add a test.' }] })
    })
    expect(screen.getByRole('list', { name: 'Comments on the plan' }).textContent).toContain('Add a test.')
    expect(screen.getByRole('button', { name: 'Reply in chat (2)' })).toBeTruthy()
  })
})

describe('PlanTabView — a plan call in progress', () => {
  it('keeps showing the saved plan until the call finishes and the plan refetches', () => {
    setPlanCall('{"action":"write","content":"# Rewrite\\n\\n1. Start ov')
    renderTab({ onClearPlan: () => {} })

    expect(screen.getByText('Write the migration')).toBeTruthy()
    expect(screen.queryByText('Start ov')).toBeNull()
    expect(screen.queryByText('Writing…')).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit plan' })).toBeTruthy()
  })

  it('stays empty while the first plan is written', () => {
    setPlanCall('{"action":"write","content":"# First\\n\\n1. Look aro')
    renderTab({ plan: null })
    expect(screen.getByText('No plan yet')).toBeTruthy()
  })
})

describe('PlanTabView — Changes', () => {
  it('switches to what changed since the last review and back, keeping Approve', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('radio', { name: 'Changes' }))
    await waitFor(() => expect(screen.getByLabelText('1 line added, 0 removed')).toBeTruthy())
    expect(screen.getByText('Changes since')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Plan' }))
    expect(screen.queryByText('Changes since')).toBeNull()
    expect(screen.getByText('Wire the endpoint')).toBeTruthy()
  })
})
