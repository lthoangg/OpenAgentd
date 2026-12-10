/**
 * ⌘T (New tab) in the shell: it shows the canvas and asks the strip for its
 * "Open in canvas" menu. Sent the way View → New Tab… sends it
 * (``dispatchAppShortcut``), since a browser keeps the real key.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { SetStateAction } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCommandPalette } from '@/components/AgentChatView/useCommandPalette'
import { useDockAddMenuRequest } from '@/components/WorkspacePanel/dock-add-menu-request'
import { APP_SHORTCUTS, dispatchAppShortcut } from '@/lib/app-shortcuts'
import { getPlatform } from '@/hooks/use-platform'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'

type Panel = null | 'changed' | 'files'
let panel: Panel = null
const setWorkspacePanel = (next: SetStateAction<Panel>) => { panel = typeof next === 'function' ? next(panel) : next }

function renderShell(workspace: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  const noop = () => {}
  return renderHook(() => useCommandPalette({
    workspace,
    paletteOpen: false,
    quickOpenOpen: false,
    sessionIdState: 's-1',
    workspacePanelOpen: panel !== null,
    handleNewSession: noop,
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
    setWorkspacePanel,
  }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
}

const pressNewTab = () => act(() => { dispatchAppShortcut(APP_SHORTCUTS.newTab, getPlatform().os) })

beforeEach(() => {
  _resetKeyboardForTests()
  panel = null
  useDockAddMenuRequest.setState({ pending: false })
})
afterEach(cleanup)

describe('New tab (⌘T) in the shell', () => {
  it('shows a hidden canvas and asks for the Open in canvas menu', () => {
    renderShell('/repo')
    pressNewTab()
    expect(panel).toBe('files')
    expect(useDockAddMenuRequest.getState().pending).toBe(true)
  })

  it('keeps the canvas on what it shows', () => {
    panel = 'changed'
    renderShell('/repo')
    pressNewTab()
    expect(panel).toBe('changed')
    expect(useDockAddMenuRequest.getState().pending).toBe(true)
  })

  it('does nothing without a workspace', () => {
    renderShell(null)
    pressNewTab()
    expect(panel).toBeNull()
    expect(useDockAddMenuRequest.getState().pending).toBe(false)
  })
})
