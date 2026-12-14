/**
 * A submitted plan waiting for approval, above the chat composer: one line
 * that names it, opens it, and approves it in the Plan tab's words. Comments
 * and Keep going's turns live with the plan, and ⌘↵ / ⌘⇧↵ belong to the Plan
 * tab, so the composer stays a composer. It steps aside while the Plan tab
 * is on screen, and while the agent works.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import type { SessionPlan } from '@/api/types'

let plan: SessionPlan | null = null
mock.module('@/queries/useSessionPlanQuery', () => ({
  useSessionPlanQuery: () => ({ data: { plan } }),
}))
let phone = false
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => phone }))

const { PlanWaitingStrip } = await import('@/components/PlanReview/PlanWaitingStrip')
const { useAgentStore } = await import('@/stores/useAgentStore')
const { runOf } = await import('@/stores/useAgentStore/run-state')
const { _resetKeyboardForTests } = await import('@/lib/keyboard/dispatcher')
const { APP_EVENTS } = await import('@/lib/app-events')
const { resetPlanSurface, usePlanSurface } = await import('@/components/PlanReview/plan-surface')
const { resetPlanDecisionChoice } = await import('@/components/PlanReview/usePlanDecision')
const { usePlanCommentsInChat } = await import('@/components/PlanReview/plan-comments-in-chat')
const { getPlatform } = await import('@/hooks/use-platform')
// The platform's own modifier: ⌘ on macOS, Ctrl elsewhere.
const mod = ['macos', 'ios'].includes(getPlatform().os) ? { metaKey: true } : { ctrlKey: true }

const SUBMITTED: SessionPlan = {
  content: '# Add coupon codes\n\n1. Model',
  updated_at: '',
  revision: 2,
  approved_revision: null,
  done_when: null,
  review: { state: 'in_review', revision: 2 },
}

let approvals: unknown[] = []
let keepGoingDefault = false

function renderStrip(ui: ReactElement = <PlanWaitingStrip />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  plan = { ...SUBMITTED }
  phone = false
  approvals = []
  keepGoingDefault = false
  resetPlanSurface()
  resetPlanDecisionChoice()
  usePlanCommentsInChat.setState({ block: null })
  useAgentStore.setState({ sessionId: 's1', sessionRun: runOf(false), markTurnResuming: () => {} })
  globalThis.fetch = mock(async (input: unknown, rawInit?: unknown) => {
    const init = rawInit as RequestInit | undefined
    const url = String(input)
    if (url.includes('/plan/approve')) {
      approvals.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ status: 'accepted', message_id: 'm' }), { status: 202 })
    }
    return new Response(JSON.stringify({ max_turns: 50, keep_going_default: keepGoingDefault }))
  }) as unknown as typeof fetch
})
afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
  useAgentStore.setState({ sessionRun: runOf(false) })
})

describe('PlanWaitingStrip', () => {
  it('names the plan in the shared words and offers Open plan and Approve', () => {
    renderStrip()
    expect(screen.getByText('Needs you · plan rev 2')).toBeTruthy()
    expect(screen.getByText('Add coupon codes')).toBeTruthy()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open plan', 'Approve'])
  })

  it('on a phone offers Open plan alone: the plan is approved where it is read', () => {
    phone = true
    const opened = mock(() => {})
    window.addEventListener(APP_EVENTS.openPlan, opened)
    renderStrip()
    expect(screen.getByText('Needs you · plan rev 2')).toBeTruthy()
    expect(screen.getByText('Add coupon codes')).toBeTruthy()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open plan'])
    fireEvent.click(screen.getByRole('button', { name: 'Open plan' }))
    window.removeEventListener(APP_EVENTS.openPlan, opened)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(usePlanSurface.getState().links).toBe(1)
  })

  it('approves the revision it names', async () => {
    renderStrip()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(approvals).toEqual([{ revision: 2 }]))
  })

  it('keeps going with "Keep going after approval" on, and has a short label for a phone', async () => {
    keepGoingDefault = true
    plan = { ...SUBMITTED, done_when: 'Coupons apply at checkout.' }
    renderStrip()
    const approve = await screen.findByRole('button', { name: 'Approve and keep going (50 turns)' })
    // The narrow composer shows the short words; CSS picks one by width.
    expect(approve.querySelector('.\\@md\\:hidden')?.textContent).toBe('Keep going (50 turns)')
    fireEvent.click(approve)
    // The default turns travel as an empty keep_going: the server fills them in.
    await waitFor(() => expect(approvals).toEqual([{ revision: 2, keep_going: {} }]))
  })

  it('waits for comments in the chat box to be sent before approving', () => {
    usePlanCommentsInChat.setState({ block: { path: null, revision: 2, comments: [{ quote: 'Model', text: 'Add a table.' }] } })
    renderStrip()
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('opens the plan', () => {
    const opened = mock(() => {})
    window.addEventListener(APP_EVENTS.openPlan, opened)
    try {
      renderStrip()
      fireEvent.click(screen.getByRole('button', { name: 'Open plan' }))
      expect(opened).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(APP_EVENTS.openPlan, opened)
    }
  })

  it('answers nothing with ⌘↵ or ⌘⇧↵: the keys belong to the plan', () => {
    renderStrip()
    fireEvent.keyDown(window, { key: 'Enter', ...mod })
    fireEvent.keyDown(window, { key: 'Enter', ...mod, shiftKey: true })
    expect(approvals).toEqual([])
  })

  it('counts as a link to the plan while mounted, so the transcript row drops its own', () => {
    const { unmount } = renderStrip()
    expect(usePlanSurface.getState().links).toBe(1)
    unmount()
    expect(usePlanSurface.getState().links).toBe(0)
  })

  it('steps aside while the Plan tab is on screen', () => {
    usePlanSurface.setState({ tabShown: true })
    const { container } = renderStrip()
    expect(container.textContent).toBe('')
  })

  it('steps aside while the agent works on a reply', () => {
    useAgentStore.setState({ sessionRun: runOf(true) })
    const { container } = renderStrip()
    expect(container.textContent).toBe('')
  })

  it('is gone for a plan nobody submitted, or one already approved', () => {
    plan = { ...SUBMITTED, review: { state: 'drafting', revision: null } }
    const { container, unmount } = renderStrip()
    expect(container.textContent).toBe('')
    unmount()
    plan = { ...SUBMITTED, approved_revision: 2, review: { state: 'approved', revision: 2 } }
    expect(renderStrip().container.textContent).toBe('')
  })
})
