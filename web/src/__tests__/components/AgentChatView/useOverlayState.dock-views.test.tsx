/**
 * useOverlayState — dock views (Tasks / Schedule / Plan).
 *
 * On desktop with a workspace, Tasks / Scheduled Tasks open review-dock tabs; a second press
 * while that tab is focused hides the dock. Phones with a workspace open the
 * scheduler in the dock sheet too but keep the Tasks popover; without a
 * workspace both fall back to the popover / overlay. The Plan tab opens in the
 * dock (or the mobile sheet) whenever there is a workspace, and a new plan
 * review brings it forward on desktop.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type React from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// The session plan, as the plan review's auto-open sees it.
let planQuery: { isPending: boolean; data?: unknown; refetch: () => Promise<unknown> } = { isPending: false, data: { plan: { content: '# A plan' } }, refetch: async () => {} }
mock.module('@/queries/useSessionPlanQuery', () => ({ useSessionPlanQuery: () => planQuery }))
const { useOverlayState } = await import('@/components/AgentChatView/useOverlayState')
import type { UseOverlayStateArgs } from '@/components/AgentChatView/useOverlayState'
import { useAgentStore } from '@/stores/useAgentStore'
import { useBtwStore } from '@/stores/useBtwStore'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen } from '@/stores/overlay-state'
import type { PendingQuestion } from '@/api/question-types'
import { questionCardOf } from '@/stores/useAgentStore/question-state'

function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
}

function renderOverlay(overrides: Partial<UseOverlayStateArgs> = {}) {
  const args: UseOverlayStateArgs = {
    isMobile: false,
    workspace: '/repo/project',
    toggleScheduler: mock(() => useUIStore.getState().toggleScheduler()),
    toggleRunPicker: mock(() => {}),
    togglePalette: mock(() => {}),
    toggleQuickOpen: mock(() => {}),
    ...overrides,
  }
  return { args, ...renderHook(() => useOverlayState(args), { wrapper }) }
}

beforeEach(() => {
  useUIStore.setState({ uiOverlay: { kind: 'none' } })
  useAgentStore.setState({ questionCard: questionCardOf(null) })
  useBtwStore.setState({ sessions: {} })
})
afterEach(() => {
  cleanup()
  useAgentStore.setState({ questionCard: questionCardOf(null) })
})

const planReview = (id: string): PendingQuestion => ({
  id,
  sessionId: 's-1',
  toolCallId: `call-${id}`,
  kind: 'plan_review',
  planRevision: 1,
  questions: [{ question: 'Review plan revision 1.', header: 'Plan review', multiple: false, options: [] }],
})

describe('useOverlayState dock views', () => {
  it('opens the dock with a tasks request on desktop instead of the popover', () => {
    const { result } = renderOverlay()
    expect(result.current.dockViewsEnabled).toBe(true)

    act(() => result.current.handleToggleTasks())

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'tasks', key: 1 })
  })

  it('hides the dock on a second press while that view is focused', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleToggleTasks())
    // The mounted dock reports its focused view back.
    act(() => result.current.setDockActiveView('tasks'))

    act(() => result.current.handleToggleTasks())
    expect(result.current.workspacePanel).toBeNull()
  })

  it('switches views without hiding when another view is focused', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleToggleTasks())
    act(() => result.current.setDockActiveView('tasks'))

    act(() => result.current.handleToggleScheduler())
    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'schedule', key: 2 })
    expect(isOverlayOpen(useUIStore.getState(), 'scheduler')).toBe(false)
  })

  it('has no tasks popover on mobile (the list stays in the thread) but opens the scheduler in the dock sheet', () => {
    const { result, args } = renderOverlay({ isMobile: true })
    expect(result.current.dockViewsEnabled).toBe(false)
    expect(result.current.schedulerInDock).toBe(true)

    act(() => result.current.handleToggleTasks())
    expect(result.current.dockViewRequest).toBeNull()

    act(() => result.current.handleToggleScheduler())
    expect(args.toggleScheduler).not.toHaveBeenCalled()
    expect(isOverlayOpen(useUIStore.getState(), 'scheduler')).toBe(false)
    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'schedule', key: 1 })

    act(() => result.current.setDockActiveView('schedule'))
    act(() => result.current.handleToggleScheduler())
    expect(result.current.workspacePanel).toBeNull()
  })

  it('keeps the scheduler overlay on mobile without a workspace', () => {
    const { result, args } = renderOverlay({ isMobile: true, workspace: null })
    expect(result.current.schedulerInDock).toBe(false)

    act(() => result.current.handleToggleScheduler())
    expect(args.toggleScheduler).toHaveBeenCalledTimes(1)
    expect(isOverlayOpen(useUIStore.getState(), 'scheduler')).toBe(true)
  })

  it('falls back to the overlay on desktop without a workspace', () => {
    const { result, args } = renderOverlay({ workspace: null })

    act(() => result.current.handleToggleScheduler())
    expect(args.toggleScheduler).toHaveBeenCalledTimes(1)
    expect(result.current.workspacePanel).toBeNull()
  })

  it('opens the dock on its Git tab, and never closes it on a second call', () => {
    const { result } = renderOverlay()

    act(() => result.current.handleOpenGit())
    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'review', key: 1 })

    act(() => result.current.setDockActiveView('review'))
    act(() => result.current.handleOpenGit())
    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'review', key: 2 })
  })
})

describe('useOverlayState Plan view', () => {
  it('opens the dock with a plan request when there is a workspace', () => {
    const { result } = renderOverlay()

    act(() => result.current.handleOpenPlan())

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 1 })
  })

  it('opens the dock sheet on mobile too', () => {
    const { result } = renderOverlay({ isMobile: true })

    act(() => result.current.handleOpenPlan())

    expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 1 })
  })

  it('does nothing without a workspace, which has no Plan tab', () => {
    const { result } = renderOverlay({ workspace: null })

    act(() => result.current.handleOpenPlan())

    expect(result.current.dockViewRequest).toBeNull()
  })

  it('brings the plan forward once per new plan review on desktop', () => {
    const { result } = renderOverlay()

    act(() => useAgentStore.setState({ questionCard: questionCardOf(planReview('q-1')) }))
    expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 1 })

    // The user closes the dock; the same review must not reopen it.
    act(() => result.current.setWorkspacePanel(null))
    act(() => useAgentStore.setState({ questionCard: questionCardOf({ ...planReview('q-1') }) }))
    expect(result.current.workspacePanel).toBeNull()

    act(() => useAgentStore.setState({ questionCard: questionCardOf(planReview('q-2')) }))
    expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 2 })
  })

  // Step 6.6 (motion review): the canvas opened on its launcher, then
  // switched to the Plan tab a frame later, once the plan had loaded.
  it('waits for the plan before it brings the plan forward', () => {
    planQuery = { isPending: true, refetch: async () => {} }
    try {
      const { result, rerender } = renderOverlay()
      act(() => useAgentStore.setState({ questionCard: questionCardOf(planReview('q-1')) }))
      expect(result.current.workspacePanel).toBeNull()
      expect(result.current.dockViewRequest).toBeNull()

      planQuery = { isPending: false, data: { plan: { content: '# A plan' } }, refetch: async () => {} }
      rerender()
      expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 1 })
    } finally {
      planQuery = { isPending: false, data: { plan: { content: '# A plan' } }, refetch: async () => {} }
    }
  })

  it('leaves the chat on screen for a plan review on mobile', () => {
    const { result } = renderOverlay({ isMobile: true })

    act(() => useAgentStore.setState({ questionCard: questionCardOf(planReview('q-1')) }))

    expect(result.current.dockViewRequest).toBeNull()
    expect(result.current.workspacePanel).toBeNull()
  })

  it('does not open the dock for an ask_user question', () => {
    const { result } = renderOverlay()

    act(() => useAgentStore.setState({ questionCard: questionCardOf({ ...planReview('q-1'), kind: undefined }) }))

    expect(result.current.dockViewRequest).toBeNull()
  })
})

describe('useOverlayState side questions', () => {
  it('opens the dock on its BTW tab on desktop with a workspace', () => {
    const { result } = renderOverlay()

    act(() => result.current.handleOpenSideQuestions('s-1'))

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'btw', key: 1 })
    // The panel above the composer stays closed: the dock shows them.
    expect(useBtwStore.getState().sessions['s-1']?.open ?? false).toBe(false)
  })

  it('never closes the dock on a second call while the tab is focused', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleOpenSideQuestions('s-1'))
    act(() => result.current.setDockActiveView('btw'))

    act(() => result.current.handleOpenSideQuestions('s-1'))
    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'btw', key: 2 })
  })

  for (const [name, overrides] of [
    ['on mobile', { isMobile: true }],
    ['without a workspace', { workspace: null }],
  ] as const) {
    it(`opens the panel above the composer ${name}`, () => {
      const { result } = renderOverlay(overrides)

      act(() => result.current.handleOpenSideQuestions('s-1'))

      expect(useBtwStore.getState().sessions['s-1']?.open).toBe(true)
      expect(result.current.dockViewRequest).toBeNull()
      expect(result.current.workspacePanel).toBeNull()
    })
  }
})

describe('useOverlayState Goal view', () => {
  it('opens the dock on its Goal tab on desktop', () => {
    const { result } = renderOverlay()

    act(() => result.current.handleOpenResult())

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'result', key: 1 })
  })

  it('opens the dock drawer on phones too', () => {
    const { result } = renderOverlay({ isMobile: true })

    act(() => result.current.handleOpenResult())

    expect(result.current.dockViewRequest).toEqual({ view: 'result', key: 1 })
  })

  it('does nothing without a workspace, which has no dock', () => {
    const { result } = renderOverlay({ workspace: null })

    act(() => result.current.handleOpenResult())

    expect(result.current.dockViewRequest).toBeNull()
    expect(result.current.workspacePanel).toBeNull()
  })
})
