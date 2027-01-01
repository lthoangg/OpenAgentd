/**
 * PlanTabView on a phone: the Comment action and the comment composer dock in
 * the review footer (on the soft keyboard), a touch selection survives the tap
 * that collapses it, the footer compacts while the keyboard is up, a
 * half-written comment survives the tab remounting, Reply in chat hands
 * the comments to the chat composer, and Send posts them from the plan
 * without leaving it (redesign 6.5).
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => true, MOBILE_QUERY: '(max-width: 767px)' }))

import { PlanTabView, UNSENT_COMMENTS_HINT } from '@/components/WorkspacePanel/PlanTabView'
import { PhoneBarSlot } from '@/components/WorkspacePanel/phone-bar-slot'
import { clearQuestionDrafts } from '@/components/AskUser/draft-cache'
import { clearPlanReviewDrafts } from '@/components/PlanReview/plan-comments'
import { usePlanCommentsInChat } from '@/components/PlanReview/plan-comments-in-chat'
import { resetPlanDecisionChoice } from '@/components/PlanReview/usePlanDecision'
import { useAgentStore } from '@/stores/useAgentStore'
import type { SessionPlan } from '@/api/types'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

const PLAN: SessionPlan = {
  content: '# Ship it\n\n1. Write the migration\n2. Wire the endpoint',
  updated_at: '2026-01-01T00:00:00Z',
  revision: 2,
  approved_revision: null,
  path: '/repo/project/.agents/plans/ship-it-0000abcd.md',
  workspace_path: '.agents/plans/ship-it-0000abcd.md',
  done_when: 'The endpoint answers and its tests pass.',
  review: { state: 'in_review', revision: 2 },
}

let answers: unknown[] = []
const sendPlanComments = mock((..._args: unknown[]) => {})
let postResult = true
let keepGoingDefault = true
const postPlanComments = mock(async (..._args: unknown[]) => postResult)

beforeEach(() => {
  answers = []
  keepGoingDefault = true
  sendPlanComments.mockClear()
  postPlanComments.mockClear()
  postResult = true
  usePlanCommentsInChat.setState({ block: null })
  clearQuestionDrafts()
  clearPlanReviewDrafts()
  resetPlanDecisionChoice()
  document.documentElement.removeAttribute('data-keyboard-open')
  useAgentStore.setState({ sessionId: 's-1', questionCard: questionCardOf(null), resolvedQuestions: {}, markTurnResuming: () => {} })
  globalThis.fetch = mock(async (input: unknown, rawInit?: unknown) => {
    const init = rawInit as RequestInit | undefined
    const url = String(input)
    if (url.includes('/plan/approve')) {
      answers.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ status: 'accepted', message_id: 'm-1' }), { status: 202 })
    }
    if (url.includes('/settings/goals')) {
      return new Response(JSON.stringify({ max_turns: 50, default_max_turns: 50, allow_questions: true, keep_going_default: keepGoingDefault }))
    }
    if (url.includes('/goal')) return new Response(JSON.stringify({ goal: null }))
    return new Response(JSON.stringify({ plan: PLAN }))
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('data-keyboard-open')
  useAgentStore.setState({ questionCard: questionCardOf(null), resolvedQuestions: {} })
})

function renderTab({ bar = false }: { bar?: boolean } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const tab = <PlanTabView plan={PLAN} sessionId="s-1" onSendPlanComments={sendPlanComments} onPostPlanComments={postPlanComments} />
  // A phone's canvas page: the navigation bar's slot takes the plan's ⋯.
  function WithBar() {
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    return (
      <>
        <span data-testid="phone-bar" ref={setSlot} />
        <PhoneBarSlot.Provider value={slot}>{tab}</PhoneBarSlot.Provider>
      </>
    )
  }
  return render(
    <QueryClientProvider client={queryClient}>
      {bar ? <WithBar /> : tab}
    </QueryClientProvider>,
  )
}

function addComment(container: HTMLElement, text = 'Make it reversible.') {
  selectText(planItem(container, 'Write the migration'))
  fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
  fireEvent.change(screen.getByLabelText('Comment'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
}

function planItem(container: HTMLElement, text: string): HTMLElement {
  return Array.from(container.querySelectorAll('li')).find((li) => li.textContent === text)!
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

function collapseSelection() {
  act(() => {
    window.getSelection()!.removeAllRanges()
    document.dispatchEvent(new Event('selectionchange'))
  })
}

async function setKeyboardOpen(open: boolean) {
  // The attribute is observed with a MutationObserver: its callback is async.
  await act(async () => {
    if (open) document.documentElement.setAttribute('data-keyboard-open', '')
    else document.documentElement.removeAttribute('data-keyboard-open')
  })
}

describe('PlanTabView on a phone', () => {
  it('folds the toolbar actions into one More menu, so none is pushed off a narrow screen', () => {
    renderTab()
    expect(screen.queryByRole('button', { name: 'Copy plan' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More plan actions' }))
    expect(screen.getByRole('menuitem', { name: 'Copy plan' })).toBeTruthy()
  })

  it('on a phone page, puts its ⋯ in the navigation bar and drops its own toolbar row', () => {
    const { container } = renderTab({ bar: true })
    // The status (rev, Needs you) is the bar's subtitle there, not a row here.
    expect(container.querySelector('[data-canvas-toolbar]')).toBeNull()
    const more = screen.getByRole('button', { name: 'More plan actions' })
    expect(screen.getByTestId('phone-bar').contains(more)).toBe(true)
    fireEvent.click(more)
    expect(screen.getByRole('menuitem', { name: 'Copy plan' })).toBeTruthy()
  })

  it('offers Comment in the footer, not floating over the selection', () => {
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))

    const action = screen.getByRole('button', { name: 'Comment on selection' })
    // The footer swaps its row for the Comment action; no floating overlay.
    expect(action.closest('[data-plan-overlay]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  it('still comments when the tap collapses the selection first', () => {
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))
    const action = screen.getByRole('button', { name: 'Comment on selection' })

    fireEvent.pointerDown(action)
    collapseSelection()
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))

    const composer = screen.getByRole('group', { name: 'New comment' })
    expect(composer.textContent).toContain('Write the migration')
  })

  it('docks the composer in the footer and focuses it from the tap', () => {
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))

    const composer = screen.getByRole('group', { name: 'New comment' })
    expect(composer.closest('.oa-prose')).toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText('Comment'))
    // The comment box takes the footer's place.
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()

    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Make it reversible.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    expect(screen.getByRole('list', { name: 'Comments on the plan' }).textContent).toContain('Make it reversible.')
    // The bar's left answer now sends them.
    expect(screen.getByRole('button', { name: 'Send 1 comment to the agent' }).textContent).toBe('Send comment')
  })

  it('keeps the comment box focused when the page selection is cleared (WebKit)', () => {
    // WebKit keeps a focused text box's caret in the page selection, so
    // clearing the selection after focusing it drops focus (and the keyboard).
    const original = Selection.prototype.removeAllRanges
    Selection.prototype.removeAllRanges = function (this: Selection) {
      original.call(this)
      ;(document.activeElement as HTMLElement | null)?.blur()
    }
    try {
      const { container } = renderTab()
      selectText(planItem(container, 'Write the migration'))
      fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))

      expect(document.activeElement).toBe(screen.getByLabelText('Comment'))
    } finally {
      Selection.prototype.removeAllRanges = original
    }
  })

  it('keeps a half-written comment when the tab remounts', () => {
    const first = renderTab()
    selectText(planItem(first.container, 'Write the migration'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Half a thought' } })
    first.unmount()

    renderTab()
    expect((screen.getByLabelText('Comment') as HTMLTextAreaElement).value).toBe('Half a thought')
    expect(screen.getByRole('group', { name: 'New comment' }).textContent).toContain('Write the migration')
  })

  it('folds saved comments into a chip while the keyboard is up', async () => {
    const { container } = renderTab()
    addComment(container)

    await setKeyboardOpen(true)
    expect(screen.queryByRole('list', { name: 'Comments on the plan' })).toBeNull()
    const chip = screen.getByRole('button', { name: '1 comment' })
    fireEvent.click(chip)
    expect(screen.getByRole('list', { name: 'Comments on the plan' })).toBeTruthy()
    // Send stays in reach.
    expect(screen.getByRole('button', { name: 'Send 1 comment to the agent' })).toBeTruthy()

    await setKeyboardOpen(false)
    // The next time the keyboard comes up, the comments start folded again.
    await setKeyboardOpen(true)
    expect(screen.queryByRole('list', { name: 'Comments on the plan' })).toBeNull()
  })

  it('says why Approve waits on its own button, with no hint line in the bar', () => {
    const { container } = renderTab()
    addComment(container)
    const approve = screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement
    expect(approve.disabled).toBe(true)
    expect(approve.getAttribute('aria-description')).toBe(UNSENT_COMMENTS_HINT)
    expect(screen.queryByText(UNSENT_COMMENTS_HINT)).toBeNull()
  })

  it('hands the comments to the message box with Reply in chat from ⋯, answering nothing', () => {
    const { container } = renderTab()
    addComment(container)
    fireEvent.click(screen.getByRole('button', { name: 'More plan actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reply in chat (1)' }))

    expect(sendPlanComments.mock.calls[0]?.[0]).toEqual({
      block: { path: '.agents/plans/ship-it-0000abcd.md', revision: 2, comments: [{ quote: 'Write the migration', text: 'Make it reversible.' }] },
      text: '',
    })
    expect(answers).toHaveLength(0)
  })

  it('sends the comments from the plan: the plan stays, the list empties, nothing is answered', async () => {
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Make it reversible.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send 1 comment to the agent' }))

    await waitFor(() => expect(postPlanComments).toHaveBeenCalledTimes(1))
    expect(postPlanComments.mock.calls[0]?.[0]).toEqual({
      path: '.agents/plans/ship-it-0000abcd.md', revision: 2, comments: [{ quote: 'Write the migration', text: 'Make it reversible.' }],
    })
    expect(sendPlanComments).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Comments on the plan' })).toBeNull())
    expect(screen.getByRole('status').textContent).toBe('Sent. The agent answers in the session and revises the plan here.')
    expect(screen.getByRole('heading', { name: 'Ship it' })).toBeTruthy()
    expect(answers).toHaveLength(0)
  })

  it('leaves no passage marked once its comment is sent', async () => {
    // The CSS Custom Highlight API, which the test DOM lacks.
    const registry = new Map<string, unknown>()
    // The test DOM's ``CSS`` is a getter that builds a new object each read.
    const g = globalThis as { Highlight?: unknown }
    const saved = { CSS: Object.getOwnPropertyDescriptor(globalThis, 'CSS'), Highlight: g.Highlight }
    Object.defineProperty(globalThis, 'CSS', { value: { highlights: registry }, configurable: true })
    g.Highlight = class { constructor(..._ranges: Range[]) {} }
    try {
      const { container } = renderTab()
      selectText(planItem(container, 'Write the migration'))
      fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
      // The phone keeps the passage in view above the box, and flashes it.
      await waitFor(() => expect(registry.has('plan-comment-active')).toBe(true))
      fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Make it reversible.' } })
      fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
      fireEvent.click(screen.getByRole('button', { name: 'Send 1 comment to the agent' }))

      await waitFor(() => expect(screen.getByRole('status')).toBeTruthy())
      expect([...registry.keys()]).toEqual([])
    } finally {
      if (saved.CSS) Object.defineProperty(globalThis, 'CSS', saved.CSS)
      g.Highlight = saved.Highlight
    }
  })

  it('keeps the comments when sending fails, and says so', async () => {
    postResult = false
    const { container } = renderTab()
    selectText(planItem(container, 'Write the migration'))
    fireEvent.click(screen.getByRole('button', { name: 'Comment on selection' }))
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Make it reversible.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send 1 comment to the agent' }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe("Couldn't send your comments. They are still here."))
    expect(screen.getByRole('list', { name: 'Comments on the plan' }).textContent).toContain('Make it reversible.')
  })

  it('rests as two answers: Reply in chat and Approve, no text box, no turns row', async () => {
    keepGoingDefault = false
    renderTab()
    expect(screen.queryByRole('textbox')).toBeNull()
    const deck = screen.getByRole('button', { name: 'Approve' }).closest('[data-plan-answers]') as HTMLElement
    expect(deck.contains(screen.getByRole('button', { name: 'Reply in chat' }))).toBe(true)
    // With no comments it only takes the user to the message box.
    expect((screen.getByRole('button', { name: 'Reply in chat' }) as HTMLButtonElement).disabled).toBe(false)
    // Keep going waits behind Approve's ⌄; the turns and the hint are not in the bar.
    await screen.findByRole('button', { name: 'More ways to approve' })
    expect(screen.queryByLabelText('Turns for this goal')).toBeNull()
    expect(screen.queryByText(/Select plan text/)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Approve and keep going/ })).toBeNull()
  })

  it('approves in one tap', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(answers).toHaveLength(1))
    expect(answers[0]).not.toHaveProperty('keep_going')
  })

  it("offers Approve and keep going, with turns to change, behind Approve's ⌄", async () => {
    keepGoingDefault = false
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'More ways to approve' }))
    const turns = screen.getByLabelText('Turns for this goal') as HTMLInputElement
    // The turns sit under the answer that uses them, after plain Approve.
    const sheet = document.querySelector('[data-action-sheet]')?.textContent ?? ''
    expect(sheet.indexOf('Approve and keep going')).toBeLessThan(sheet.indexOf('Keep going for'))
    expect(sheet.indexOf('Approve')).toBeLessThan(sheet.indexOf('Approve and keep going'))
    fireEvent.change(turns, { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: /^Approve and keep going \(12 turns\)/ }))
    await waitFor(() => expect(answers).toHaveLength(1))
    expect(JSON.stringify(answers[0])).toContain('12')
  })

  it('keeps going in one tap when Settings say to keep going', async () => {
    keepGoingDefault = true
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and keep going (50 turns)' }))
    await waitFor(() => expect(answers).toHaveLength(1))
    expect(answers[0]).toEqual({ revision: 2, keep_going: {} })
  })

  it('leaves plain Approve out of the sheet when Settings say to keep going', async () => {
    keepGoingDefault = true
    renderTab()
    await screen.findByRole('button', { name: 'Approve and keep going (50 turns)' })
    fireEvent.click(screen.getByRole('button', { name: 'More ways to approve' }))
    const sheet = document.querySelector('[data-action-sheet]') as HTMLElement
    expect(sheet.textContent).toContain('Keep going for')
    expect(Array.from(sheet.querySelectorAll('button'), (b) => b.textContent?.trim()).some((t) => t === 'Approve')).toBe(false)
  })
})
