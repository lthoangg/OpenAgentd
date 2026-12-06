/**
 * useOverlayState — app events.
 *
 * Native menus and other shells reach chat-shell actions that have no
 * keyboard shortcut through window events (``APP_EVENTS``).
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type React from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useOverlayState, type UseOverlayStateArgs } from '@/components/AgentChatView/useOverlayState'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { requestTerminalRun } from '@/lib/terminal-run'
import { useUIStore } from '@/stores/useUIStore'
import { useLayoutStore } from '@/stores/useLayoutStore'

const DEFAULT_WIDTH = window.innerWidth

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  window.dispatchEvent(new Event('resize'))
}

const realMatchMedia = window.matchMedia
/** A touch-first device: ``(pointer: coarse)`` matches. */
function setTouchFirst(touch: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: touch && query === '(pointer: coarse)',
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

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
  useUIStore.setState({
    schedulerOpen: false,
    runPickerOpen: false,
    paletteOpen: false,
    quickOpenOpen: false,
    schedulerOpenPending: false,
    scheduledTaskFocus: null,
  })
})
afterEach(() => {
  cleanup()
  setViewportWidth(DEFAULT_WIDTH)
  window.matchMedia = realMatchMedia
})

describe('useOverlayState app events', () => {
  it('opens the scheduler dock tab on toggleScheduler', () => {
    const { result } = renderOverlay()

    act(() => dispatchAppEvent(APP_EVENTS.toggleScheduler))

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'schedule', key: 1 })
  })

  it('falls back to the scheduler overlay without a workspace', () => {
    const { args } = renderOverlay({ workspace: null })

    act(() => dispatchAppEvent(APP_EVENTS.toggleScheduler))

    expect(args.toggleScheduler).toHaveBeenCalledTimes(1)
    expect(useUIStore.getState().schedulerOpen).toBe(true)
  })

  // A sidebar task opens the scheduler on it; asking again must not close it.
  it('opens the scheduler and keeps it open on openScheduler', () => {
    const { result } = renderOverlay()

    act(() => dispatchAppEvent(APP_EVENTS.openScheduler))
    act(() => dispatchAppEvent(APP_EVENTS.openScheduler))

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'schedule', key: 2 })

    cleanup()
    renderOverlay({ workspace: null })
    act(() => dispatchAppEvent(APP_EVENTS.openScheduler))
    act(() => dispatchAppEvent(APP_EVENTS.openScheduler))
    expect(useUIStore.getState().schedulerOpen).toBe(true)
  })

  it('expands the sidebar and requests the folder picker on openWorkspace', () => {
    setViewportWidth(1440)
    useLayoutStore.getState().setSidebarCollapsed(true, false)
    const { result } = renderOverlay()

    act(() => dispatchAppEvent(APP_EVENTS.openWorkspace))

    expect(result.current.openWorkspaceDialogKey).toBe(1)
    expect(result.current.sidebarCollapsed).toBe(false)
  })

  // A narrow desktop window still pushes the chat with the sidebar, as
  // desktop apps do, while the chat keeps its width beside it.
  it('keeps the sidebar beside the chat in a 1024px window with the canvas closed', () => {
    setViewportWidth(1024)
    useLayoutStore.getState().setSidebarCollapsed(true, false)
    const { result } = renderOverlay()
    expect(result.current.sidebarDrawer).toBe(false)

    act(() => result.current.handleSidebarToggle())

    expect(result.current.sidebarCollapsed).toBe(false)
    expect(result.current.sidebarDrawerOpen).toBe(false)
  })

  // From 1024 to 1279 opening the canvas folds the sidebar: it covers the
  // chat as a drawer (⌘B), and the remembered column state is left alone.
  it('folds the sidebar into a drawer in a 1200px window when the canvas opens', () => {
    setViewportWidth(1200)
    useLayoutStore.getState().setSidebarCollapsed(false, false)
    const { result } = renderOverlay()
    expect(result.current.sidebarDrawer).toBe(false)

    act(() => result.current.handleOpenGit())

    expect(result.current.sidebarDrawer).toBe(true)
    expect(result.current.sidebarDrawerOpen).toBe(false)
    act(() => result.current.handleSidebarToggle())
    expect(result.current.sidebarDrawerOpen).toBe(true)
    expect(useLayoutStore.getState().sidebarCollapsed).toBe(false)
  })

  // Below 1024 px one panel shows at a time: the sidebar is a drawer over
  // the chat, so it opens, and the remembered column state is left alone.
  it('opens the sidebar drawer on openWorkspace below 1024px', () => {
    setTouchFirst(true)
    setViewportWidth(900)
    useLayoutStore.getState().setSidebarCollapsed(true, false)
    const { result } = renderOverlay()
    expect(result.current.sidebarDrawer).toBe(true)

    act(() => dispatchAppEvent(APP_EVENTS.openWorkspace))

    expect(result.current.openWorkspaceDialogKey).toBe(1)
    expect(result.current.sidebarDrawerOpen).toBe(true)
    expect(useLayoutStore.getState().sidebarCollapsed).toBe(true)
  })

  it('closes the drawer once the window is wide enough for the sidebar column', () => {
    setTouchFirst(true)
    setViewportWidth(900)
    const { result } = renderOverlay()
    act(() => result.current.handleSidebarToggle())
    expect(result.current.sidebarDrawerOpen).toBe(true)

    act(() => setViewportWidth(1440))

    expect(result.current.sidebarDrawer).toBe(false)
    expect(result.current.sidebarDrawerOpen).toBe(false)
  })

  it('opens the Review panel and asks it to split right, then down', () => {
    const { result } = renderOverlay()

    act(() => dispatchAppEvent(APP_EVENTS.splitReviewPanel))
    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockLayoutRequest).toEqual({ action: 'split-right', key: 1 })

    act(() => dispatchAppEvent(APP_EVENTS.splitReviewPanelDown))
    expect(result.current.dockLayoutRequest).toEqual({ action: 'split-down', key: 2 })
  })

  it('opens a terminal tab on openTerminal', () => {
    const { result } = renderOverlay()

    act(() => dispatchAppEvent(APP_EVENTS.openTerminal))

    expect(result.current.workspacePanel).toBe('files')
    expect(result.current.terminalOpenKey).toBe(1)
  })

  // A shell code block's Run in terminal button.
  it('opens the Review panel and hands a command to the dock, a new key each time', () => {
    const { result } = renderOverlay()

    act(() => { requestTerminalRun('echo hi\n') })
    expect(result.current.workspacePanel).toBe('files')
    expect(result.current.terminalRunRequest).toEqual({ command: 'echo hi', key: 1 })

    act(() => { requestTerminalRun('echo hi') })
    expect(result.current.terminalRunRequest).toEqual({ command: 'echo hi', key: 2 })
  })

  it('takes no command without a workspace, or once unmounted', () => {
    const none = renderOverlay({ workspace: null })
    expect(requestTerminalRun('ls')).toBe(false)
    expect(none.result.current.terminalRunRequest).toBeNull()
    none.unmount()

    const { unmount } = renderOverlay()
    unmount()
    expect(requestTerminalRun('ls')).toBe(false)
  })

  // The transcript's plan review card opens the plan through this event.
  it('opens the Plan tab on openPlan', () => {
    const { result } = renderOverlay()

    act(() => dispatchAppEvent(APP_EVENTS.openPlan))

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'plan', key: 1 })
  })

  it('stops listening once unmounted', () => {
    const { args, unmount } = renderOverlay({ workspace: null })
    unmount()

    dispatchAppEvent(APP_EVENTS.toggleScheduler)

    expect(args.toggleScheduler).not.toHaveBeenCalled()
  })

  // The home-screen widget's deep link can arrive before the chat view mounts.
  it('opens the scheduler a deep link asked for before it mounted, once', () => {
    useUIStore.getState().requestSchedulerOpen('task-7')

    const { result } = renderOverlay()

    expect(result.current.dockViewRequest).toEqual({ view: 'schedule', key: 1 })
    expect(useUIStore.getState().schedulerOpen).toBe(false)
    expect(useUIStore.getState().scheduledTaskFocus).toBe('task-7')
    expect(useUIStore.getState().schedulerOpenPending).toBe(false)

    cleanup()
    const again = renderOverlay()
    expect(again.result.current.dockViewRequest).toBeNull()
  })

  it('opens the scheduler when a deep link asks while mounted', () => {
    const { result } = renderOverlay()

    act(() => useUIStore.getState().requestSchedulerOpen(null))

    expect(result.current.dockViewRequest).toEqual({ view: 'schedule', key: 1 })
  })
})
