/**
 * useOverlayState — dock views (Schedule / Git / Plan).
 *
 * On desktop with a workspace, Scheduled Tasks open a review-dock tab; a second press
 * while that tab is focused hides the dock. Phones with a workspace open the
 * scheduler in the dock sheet too; without a workspace it falls back to the
 * overlay. The Plan tab opens in the
 * dock (or the mobile sheet) whenever there is a workspace, and a plan the
 * agent submits brings it forward on desktop.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup } from '@testing-library/react'

// The session plan, as the plan review's auto-open sees it.
let planQuery: { isPending: boolean; data?: unknown; refetch: () => Promise<unknown> } = { isPending: false, data: { plan: { content: '# A plan' } }, refetch: async () => {} }
mock.module('@/queries/useSessionPlanQuery', () => ({ useSessionPlanQuery: () => planQuery }))
const { useOverlayState } = await import('@/components/AgentChatView/useOverlayState')
import type { UseOverlayStateArgs } from '@/components/AgentChatView/useOverlayState'
import { useAgentStore } from '@/stores/useAgentStore'
import { useBtwStore } from '@/stores/useBtwStore'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen } from '@/stores/overlay-state'
import { runOf } from '@/stores/useAgentStore/run-state'
import { questionCardOf } from '@/stores/useAgentStore/question-state'
import { renderOverlayWith } from '@/__tests__/helpers/chatview/overlay-harness'

const renderOverlay = (overrides: Partial<UseOverlayStateArgs> = {}) => renderOverlayWith(useOverlayState, overrides)

beforeEach(() => {
  useUIStore.setState({ uiOverlay: { kind: 'none' } })
  useAgentStore.setState({ sessionId: 's-1', questionCard: questionCardOf(null), sessionRun: runOf(false) })
  useBtwStore.setState({ sessions: {} })
})
afterEach(() => {
  cleanup()
  useAgentStore.setState({ questionCard: questionCardOf(null) })
})

/** A plan the agent submitted at ``revision``, waiting for the user. */
const submitted = (revision: number) => ({ content: '# A plan', updated_at: '', revision, approved_revision: null, review: { state: 'in_review', revision } })

describe('useOverlayState dock views', () => {
  it('opens the dock with a schedule request on desktop instead of the overlay', () => {
    const { result } = renderOverlay()
    expect(result.current.dockViewsEnabled).toBe(true)

    act(() => result.current.handleToggleScheduler())

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'schedule', key: 1 })
  })

  it('hides the dock on a second press while that view is focused', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleToggleScheduler())
    // The mounted dock reports its focused view back.
    act(() => result.current.setDockActiveView('schedule'))

    act(() => result.current.handleToggleScheduler())
    expect(result.current.workspacePanel).toBeNull()
  })

  it('switches views without hiding when another view is focused', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleOpenGit())
    act(() => result.current.setDockActiveView('review'))

    act(() => result.current.handleToggleScheduler())
    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'schedule', key: 2 })
    expect(isOverlayOpen(useUIStore.getState(), 'scheduler')).toBe(false)
  })

  it('opens the scheduler in the dock sheet on mobile', () => {
    const { result, args } = renderOverlay({ isMobile: true })
    expect(result.current.dockViewsEnabled).toBe(false)
    expect(result.current.schedulerInDock).toBe(true)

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

  it('brings the plan forward once per submitted revision on desktop', () => {
    const { result, rerender } = renderOverlay()
    try {
      planQuery = { isPending: false, data: { plan: submitted(1) }, refetch: async () => {} }
      rerender()
      expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 1 })

      // The user closes the dock; the same submission must not reopen it.
      act(() => result.current.setWorkspacePanel(null))
      rerender()
      expect(result.current.workspacePanel).toBeNull()

      planQuery = { isPending: false, data: { plan: submitted(2) }, refetch: async () => {} }
      rerender()
      expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 2 })
    } finally {
      planQuery = { isPending: false, data: { plan: { content: '# A plan' } }, refetch: async () => {} }
    }
  })

  it('waits for the agent to stop before it brings the plan forward', () => {
    planQuery = { isPending: false, data: { plan: submitted(1) }, refetch: async () => {} }
    useAgentStore.setState({ sessionRun: runOf(true) })
    try {
      const { result, rerender } = renderOverlay()
      expect(result.current.dockViewRequest).toBeNull()
      act(() => useAgentStore.setState({ sessionRun: runOf(false) }))
      rerender()
      expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 1 })
    } finally {
      planQuery = { isPending: false, data: { plan: { content: '# A plan' } }, refetch: async () => {} }
      useAgentStore.setState({ sessionRun: runOf(false) })
    }
  })

  it('leaves the session on screen for a submitted plan on mobile', () => {
    planQuery = { isPending: false, data: { plan: submitted(1) }, refetch: async () => {} }
    try {
      const { result } = renderOverlay({ isMobile: true })
      expect(result.current.dockViewRequest).toBeNull()
      expect(result.current.workspacePanel).toBeNull()
    } finally {
      planQuery = { isPending: false, data: { plan: { content: '# A plan' } }, refetch: async () => {} }
    }
  })

  it('does not open the dock for a plan nobody submitted', () => {
    planQuery = { isPending: false, data: { plan: { ...submitted(1), review: { state: 'drafting', revision: null } } }, refetch: async () => {} }
    try {
      const { result } = renderOverlay()
      expect(result.current.dockViewRequest).toBeNull()
    } finally {
      planQuery = { isPending: false, data: { plan: { content: '# A plan' } }, refetch: async () => {} }
    }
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
