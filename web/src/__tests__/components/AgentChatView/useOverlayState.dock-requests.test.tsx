/**
 * useOverlayState — requests to the Review panel.
 *
 * Every request (view, diff, terminal, split, the launcher's focus) is a slot
 * of one machine: pending until the dock reports it took it up, then no longer
 * offered, so a dock that mounts later does not replay it and a new request is
 * a new key.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useOverlayState } from '@/components/AgentChatView/useOverlayState'
import { setCanvasCloseGuard } from '@/components/WorkspacePanel/canvas-close-guard'
import { useAgentStore } from '@/stores/useAgentStore'
import { useUIStore } from '@/stores/useUIStore'
import { questionCardOf } from '@/stores/useAgentStore/question-state'
import { queryWrapper } from '@/__tests__/helpers/chatview/overlay-harness'

const wrapper = queryWrapper

const renderOverlay = () =>
  renderHook(
    () => useOverlayState({
      isMobile: false,
      workspace: '/repo/project',
      toggleScheduler: mock(() => {}),
      toggleRunPicker: mock(() => {}),
      togglePalette: mock(() => {}),
      toggleQuickOpen: mock(() => {}),
    }),
    { wrapper },
  )

beforeEach(() => {
  useUIStore.setState({ uiOverlay: { kind: 'none' } })
  useAgentStore.setState({ questionCard: questionCardOf(null) })
})
afterEach(cleanup)

describe('useOverlayState dock requests', () => {
  it('stops offering a request once the dock took it up, and the next one is a new key', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleOpenPlan())
    expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 1 })

    act(() => result.current.onDockRequestHandled('view', 1))
    // A dock that mounts now has nothing to replay.
    expect(result.current.dockViewRequest).toBeNull()

    act(() => result.current.handleOpenPlan())
    expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 2 })
  })

  it('keeps the kinds of request apart', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleOpenTerminal())
    act(() => result.current.handleOpenPlan())
    expect(result.current.terminalOpenKey).toBe(1)

    act(() => result.current.onDockRequestHandled('view', 1))
    expect(result.current.dockViewRequest).toBeNull()
    expect(result.current.terminalOpenKey).toBe(1)

    act(() => result.current.onDockRequestHandled('terminalOpen', 1))
    expect(result.current.terminalOpenKey).toBe(0)
  })

  it('does not let the report of a replaced request use up the new one', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleOpenPlan())
    act(() => result.current.handleOpenResult())
    expect(result.current.dockViewRequest).toEqual({ view: 'result', key: 2 })

    act(() => result.current.onDockRequestHandled('view', 1))
    expect(result.current.dockViewRequest).toEqual({ view: 'result', key: 2 })
  })

  it('asks the launcher to take focus when the user opens an empty panel, once', () => {
    const { result } = renderOverlay()
    act(() => result.current.handleWorkspaceFiles())
    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockLauncherFocusKey).toBe(1)

    act(() => result.current.onDockRequestHandled('launcherFocus', 1))
    expect(result.current.dockLauncherFocusKey).toBe(0)
  })

  it('asks before the canvas button or its key hides a canvas that holds unsaved input', () => {
    let close = () => {}
    let dirty = true
    const remove = setCanvasCloseGuard({ dirty: () => dirty, ask: (discard) => { close = discard } })
    const { result } = renderOverlay()
    act(() => result.current.handleWorkspaceFiles())
    act(() => result.current.handleWorkspaceFiles())
    expect(result.current.workspacePanel).toBe('changed')
    act(() => close())
    expect(result.current.workspacePanel).toBeNull()

    dirty = false
    act(() => result.current.handleWorkspaceFiles())
    act(() => result.current.handleWorkspaceFiles())
    expect(result.current.workspacePanel).toBeNull()
    remove()
  })
})
