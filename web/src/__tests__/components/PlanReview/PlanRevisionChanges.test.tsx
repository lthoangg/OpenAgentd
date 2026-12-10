/**
 * What changed between plan revisions: the Plan tab's Changes view and the
 * "+a −b since rev X" line on a transcript plan submission.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { ReactElement } from 'react'
import { cleanup, fireEvent, render as renderUi, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import type { SessionPlan, SessionPlanRevision } from '@/api/types'
import { PlanRevisionChanges } from '@/components/PlanReview/PlanRevisionChanges'
import { PlanReviewCard } from '@/components/PlanReview/PlanReviewCard'
import { resetPlanSurface } from '@/components/PlanReview/plan-surface'
import { usePlanChangesView } from '@/components/PlanReview/plan-revisions'
import { APP_EVENTS } from '@/lib/app-events'
import { useAgentStore } from '@/stores/useAgentStore'
import { runOf } from '@/stores/useAgentStore/run-state'

function render(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderUi(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

const TEXTS: Record<number, string> = {
  1: '# Ship it\n1. Build',
  2: '# Ship it\n1. Build\n2. Test',
  3: '# Ship it\n1. Build it\n2. Test\n3. Release',
}

const PLAN: SessionPlan & { revision: number } = {
  content: TEXTS[3],
  updated_at: '2026-12-10T00:00:00Z',
  revision: 3,
  approved_revision: null,
  review: { state: 'in_review', revision: 3 },
}

function rev(revision: number, extra: Partial<SessionPlanRevision> = {}): SessionPlanRevision {
  return { revision, author: 'agent', at: '2026-12-10T00:00:00Z', submitted: false, approved: false, ...extra }
}

let kept: SessionPlanRevision[] = []
let requested: string[] = []

beforeEach(() => {
  kept = [rev(1, { submitted: true }), rev(2, { author: 'user' }), rev(3, { submitted: true })]
  requested = []
  usePlanChangesView.setState({ bySession: {} })
  resetPlanSurface()
  useAgentStore.setState({ sessionId: 's-1', sessionRun: runOf(false) })
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    requested.push(url)
    const one = url.match(/\/plan\/revisions\/(\d+)$/)
    if (one) {
      const n = Number(one[1])
      return kept.some((r) => r.revision === n)
        ? new Response(JSON.stringify({ revision: n, content: TEXTS[n] }))
        : new Response(JSON.stringify({ detail: 'not kept' }), { status: 404 })
    }
    if (url.endsWith('/plan/revisions')) return new Response(JSON.stringify({ current: 3, revisions: kept }))
    return new Response(JSON.stringify({ plan: PLAN }))
  }) as typeof fetch
})

afterEach(cleanup)

function changes(range = { from: null as number | null, to: null as number | null }, onRange = () => {}) {
  return render(<PlanRevisionChanges sessionId="s-1" plan={PLAN} range={range} onRange={onRange} />)
}

describe('PlanRevisionChanges', () => {
  it('shows what changed since the revision the user last reviewed', async () => {
    const { container } = changes()
    await waitFor(() => expect(screen.getByLabelText('3 lines added, 1 removed')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Compare from revision' }).textContent).toContain('rev 1')
    expect(container.textContent).toContain('1. Build it')
    expect(container.textContent).toContain('3. Release')
    // The current revision's text is the plan's own, not fetched again.
    expect(requested.some((url) => url.endsWith('/revisions/3'))).toBe(false)
  })

  it('compares the two revisions the user picked', async () => {
    changes({ from: 2, to: null })
    await waitFor(() => expect(screen.getByLabelText('2 lines added, 1 removed')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Compare from revision' }).textContent).toContain('rev 2')
  })

  it('says so for a plan whose earlier revisions were not kept', async () => {
    kept = [rev(3)]
    changes()
    await waitFor(() => expect(screen.getByText("Earlier revisions weren't kept.")).toBeTruthy())
  })

  describe('which part changed', () => {
    const body = Array.from({ length: 10 }, (_, i) => `- point ${i + 1}`).join('\n')
    const OLD = `# Ship it\n\n## Approach\n1. Build\n\n## Notes\n${body}\n\n## Done\nTests pass`
    const NEW = `# Ship it\n\n## Approach\n1. Build\n2. Test\n\n## Notes\n${body}\n\n## Done\nTests and lint pass`
    const saved = TEXTS[1]
    beforeEach(() => { TEXTS[1] = OLD })
    afterEach(() => { TEXTS[1] = saved })

    function render3() {
      return render(<PlanRevisionChanges sessionId="s-1" plan={{ ...PLAN, content: NEW }} range={{ from: 1, to: null }} onRange={() => {}} />)
    }

    it('names each changed section, and each change block opens with its section', async () => {
      render3()
      const nav = await screen.findByRole('navigation', { name: 'Changed sections' })
      expect(nav.textContent).toBe('Changed inApproachDone')
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      // The jump lands on the Done block's label.
      expect(document.activeElement?.textContent).toBe('Done')
    })

    it('folds the long unchanged run between changes, and shows it on a press', async () => {
      const { container } = render3()
      // Between the changes: the Notes section, less 2 lines at each end.
      const fold = await screen.findByRole('button', { name: 'Show 10 unchanged lines' })
      expect(container.textContent).not.toContain('point 5')
      fireEvent.click(fold)
      expect(container.textContent).toContain('point 5')
      expect(screen.queryByRole('button', { name: 'Show 10 unchanged lines' })).toBeNull()
      // Above the first change, only the 2 lines next to it stay.
      expect(screen.getByRole('button', { name: 'Show 2 unchanged lines' })).toBeTruthy()
    })
  })
})

describe('the plan submission row', () => {
  const SUBMITTED = "Submitted plan revision 3 for review. Your turn ends here; the user's decision arrives as their next message."

  it('counts the changes since the last review and opens them in the Plan tab', async () => {
    const opened = mock(() => {})
    window.addEventListener(APP_EVENTS.openPlan, opened)
    render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    const delta = await screen.findByRole('button', { name: 'Show changes since revision 1: 3 lines added, 1 removed' })
    expect(delta.textContent).toBe('+3 −1 since rev 1')
    fireEvent.click(delta)
    expect(usePlanChangesView.getState().bySession['s-1']).toEqual({ from: 1, to: 3 })
    expect(opened).toHaveBeenCalledTimes(1)
    window.removeEventListener(APP_EVENTS.openPlan, opened)
  })

  it('shows no count for a first revision', async () => {
    kept = [rev(3, { submitted: true })]
    const { container } = render(<PlanReviewCard toolCallId="call-1" result={SUBMITTED} done />)
    await waitFor(() => expect(container.textContent).toContain('Needs you'))
    await waitFor(() => expect(requested.some((url) => url.endsWith('/plan/revisions'))).toBe(true))
    expect(screen.queryByText(/since rev/)).toBeNull()
  })
})
