/**
 * The ``newSession`` app event starts a new session from outside the shell
 * (Settings → About's Getting started). A key press would be swallowed
 * while Settings is still unmounting.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCommandPalette } from '@/components/AgentChatView/useCommandPalette'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'

afterEach(cleanup)

describe('newSession app event', () => {
  it('starts a new session, and stops listening once the shell unmounts', () => {
    let started = 0
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
    const noop = () => {}
    const view = renderHook(() => useCommandPalette({
      workspace: '/repo',
      paletteOpen: false,
      quickOpenOpen: false,
      sessionIdState: 's-1',
      workspacePanelOpen: false,
      handleNewSession: () => { started += 1 },
      handleWorkspaceFiles: noop,
      handleOpenGit: noop,
      handleOpenHistory: noop,
      handleSidebarToggle: noop,
      handleToggleRunPicker: noop,
      handleTogglePalette: noop,
      handleToggleQuickOpen: noop,
      handleToggleScheduler: noop,
      handleOpenTerminal: noop,
      handleOpenSideQuestions: noop,
      setFileViewer: noop,
      setFileOpenKey: noop,
      setWorkspacePanel: noop,
    }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })

    act(() => dispatchAppEvent(APP_EVENTS.newSession))
    expect(started).toBe(1)
    view.unmount()
    act(() => dispatchAppEvent(APP_EVENTS.newSession))
    expect(started).toBe(1)
  })
})
