import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, fireEvent, screen } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import type React from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { runOf } from '@/stores/useAgentStore/run-state'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { MODE_SETTLED } from '@/stores/useAgentStore/mode-switch-state'
import { REVERT_LIVE } from '@/stores/useAgentStore/revert-state'
import { NO_QUEUED_CHANGES } from '@/stores/useAgentStore/queued-message-state'

const setValueMock = mock(() => {})
const setFilesMock = mock(() => {})
const addFilesMock = mock(() => {})

mock.module('@tanstack/react-router', () => ({
  useNavigate: () => mock(() => Promise.resolve()),
}))

mock.module('@tanstack/react-query', () => ({
  QueryClient: class {},
  useQueryClient: () => ({}),
  useQuery: () => ({ data: undefined, isLoading: false }),
  useInfiniteQuery: () => ({ data: undefined, isLoading: false }),
  QueryClientProvider: ({ children }: { children: unknown }) => children,
}))

mock.module('@/queries/useTodosQuery', () => ({ useTodosQuery: () => ({ data: { todos: [] } }) }))
mock.module('@/queries/useSessionPlanQuery', () => ({
  useSessionPlanQuery: () => ({ data: { plan: null } }),
  useClearSessionPlanMutation: () => ({ mutate: () => {} }),
}))
mock.module('@/queries/useSessionGoalQuery', () => ({
  useSessionGoalQuery: () => ({ data: undefined }),
  useGoalActionMutation: () => ({ mutate: () => {} }),
  useGoalControls: () => undefined,
}))
mock.module('@/queries', () => ({
  useProvidersQuery: () => ({ data: { providers: [] } }),
}))
mock.module('@/queries/useCommandsQuery', () => ({ useCommandsQuery: () => ({ data: { commands: [] } }) }))
mock.module('@/queries/useSnippetsQuery', () => ({ useSnippetsQuery: () => ({ data: { snippets: [] } }) }))
mock.module('@/queries/useAgentsQuery', () => ({
  useAgentsQuery: () => ({ data: { agents: [{ name: 'code', capabilities: undefined }] }, isLoading: false }),
}))
mock.module('@/queries/useFileRefsQuery', () => ({ useFileRefsQuery: () => ({ refs: [] }) }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
mock.module('@/hooks/use-platform', () => ({ usePlatform: () => ({ isMacOverlay: false, os: 'linux' }) }))
mock.module('@/hooks/use-tauri-drag', () => ({ useTauriDrag: () => ({}) }))
mock.module('@/hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: () => {} }))
mock.module('@/stores/useUIStore', () => ({
  useUIStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    schedulerOpen: false,
    runPickerOpen: false,
    toggleScheduler: () => {},
    toggleRunPicker: () => {},
    closeScheduler: () => {},
    closeRunPicker: () => {},
  }),
}))
mock.module('@/stores/useToastStore', () => ({ useToastStore: () => ({ push: () => {} }) }))
mock.module('@/stores/cache-invalidation-bridge', () => ({ prependSession: () => {}, prependWorkspaceSession: () => {} }))
mock.module('@/api/client', () => ({
  listCodingWorkspaceFiles: async () => [],
  getCodingWorkspaceTree: async () => ({ repositories: [], groups: [] }),
  setCodingWorkspaceVisibility: async () => ({}),
  renderCommand: async () => ({ content: '' }),
  renderSnippet: async () => ({ content: '' }),
  resolveApiUrl: () => null,
  resolveSession: async () => ({ id: 'new-session', created: true }),
}))
mock.module('@/utils/workspace', () => ({ saveLastWorkspace: () => {}, removeWorkspace: () => {}, workspaceLabel: (workspace: string) => workspace, sameWorkspacePath: (a: string, b: string) => a === b, getChatWorkspaceEntry: () => null, setChatWorkspaceEntry: () => {} }))
mock.module('@/lib/tray', () => ({ setTraySession: () => {} }))
mock.module('@/components/AgentView', () => ({ AgentView: () => null }))
mock.module('@/components/WorkspaceInfoCard', () => ({ WorkspaceInfoCard: () => null, RecentSessionsList: () => null, ChatNote: () => null }))
mock.module('@/components/Sidebar', () => ({ Sidebar: () => null }))
mock.module('@/components/WorkspacePanel', () => ({
  WorkspacePanel: ({ onClose }: { onClose: () => void }) => (
    <aside data-testid="coding-workspace-panel">
      <button type="button" onClick={onClose}>Close workspace panel</button>
    </aside>
  ),
}))
mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="presence-boundary">{children}</div>
  ),
}))
mock.module('@/components/AgentChatView/AgentChatHeader', () => ({
  AgentChatHeader: ({ onWorkspaceFiles }: { onWorkspaceFiles: () => void }) => (
    <button type="button" onClick={onWorkspaceFiles}>Toggle workspace panel</button>
  ),
}))
mock.module('@/components/AgentChatView/AgentChatPanels', () => ({ AgentChatPanels: () => null }))
mock.module('@/components/AgentChatView/useAgentCommands', () => ({ useAgentCommands: () => [] }))
mock.module('@/components/AgentChatView/usePaletteSwitchCommands', () => ({ usePaletteSwitchCommands: () => [] }))
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    { setValue: (value: string) => void; setFiles: (files: File[]) => void; addFiles: (files: File[]) => void },
    unknown
  >(function ComposerMock(_, ref) {
    useImperativeHandle(ref, () => ({
      setValue: setValueMock,
      setFiles: setFilesMock,
      addFiles: addFilesMock,
    }))
    return null
  }),
}))

mock.module('@/stores/useAgentStore', () => {
  const state = {
    connectStream: () => null,
    disconnect: () => {},
    loadAgentStatus: async () => {},
    loadSession: async () => {},
    sendMessage: async () => {},
    beginResolvedSession: () => {},
    consumeResolvedSessionReady: () => false,
    setActiveAgent: () => {},
    setSessionModelSettings: () => {},
    setupRequired: null,
    dismissSetupRequired: () => {},
    activeAgent: 'code',
    agentStreams: { lead: { blocks: [], currentBlocks: [], status: 'idle', lastError: null, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 } } },
    agentNames: ['lead'],
    sessionRun: runOf(false),
    questionCard: { kind: 'none' as const },
    isContinuing: false,
    sessionId: 'test-session',
    sessionTitle: null,
    sessionModel: null,
    sessionThinkingLevel: null,
    sessionFastMode: false,
    leadName: 'lead',
    streamLink: linkOf(false),
    modeSwitch: MODE_SETTLED,
    revertState: REVERT_LIVE,
    queuedCancels: NO_QUEUED_CHANGES,
  }
  return {
    useAgentStore: Object.assign(
      (selector: (draft: typeof state) => unknown) => selector(state),
      {
        getState: () => state,
        setState: (partial: Partial<typeof state>) => Object.assign(state, partial),
      },
    ),
  }
})

afterEach(cleanup)

beforeEach(() => {
  setValueMock.mockClear()
  setFilesMock.mockClear()
  addFilesMock.mockClear()
})

describe('AgentChatView coding workspace panel', () => {
  it('renders the panel inside an exit-animation boundary', async () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)

    fireEvent.click(screen.getByRole('button', { name: 'Toggle workspace panel' }))

    // The dock is a lazily loaded chunk, so it appears after its import settles.
    const panel = await screen.findByTestId('coding-workspace-panel')
    expect(panel.closest('[data-testid="presence-boundary"]')).not.toBeNull()
  })
})

describe('AgentChatView drag-and-drop files', () => {
  it('marks the chat column as a drop zone so the global guard lets drops through', () => {
    const { container } = render(<AgentChatView sessionId="test-session" />)

    // usePreventStrayFileDrop swallows file drops outside [data-file-drop-zone]
    // to stop the browser navigating away from the app.
    expect(container.querySelector('#main')?.hasAttribute('data-file-drop-zone')).toBe(true)
  })

  it('shows and hides overlay on drag events, and adds files on drop', () => {
    const { container, queryByText } = render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)

    const mainEl = container.querySelector('#main')
    expect(mainEl).not.toBeNull()
    if (!mainEl) return

    // Initially overlay is not visible
    expect(queryByText('Drop files to attach')).toBeNull()

    // Drag enter with non-files (e.g. text) should NOT show the overlay
    fireEvent.dragEnter(mainEl, {
      dataTransfer: {
        types: ['text/plain'],
      },
    })
    expect(queryByText('Drop files to attach')).toBeNull()

    // Drag enter with files should show the overlay
    fireEvent.dragEnter(mainEl, {
      dataTransfer: {
        types: ['Files'],
      },
    })
    expect(queryByText('Drop files to attach')).not.toBeNull()

    // Drag leave should hide the overlay
    fireEvent.dragLeave(mainEl, {
      dataTransfer: {
        types: ['Files'],
      },
    })
    expect(queryByText('Drop files to attach')).toBeNull()

    // Drag enter again
    fireEvent.dragEnter(mainEl, {
      dataTransfer: {
        types: ['Files'],
      },
    })
    expect(queryByText('Drop files to attach')).not.toBeNull()

    // Drop files
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' })
    fireEvent.drop(mainEl, {
      dataTransfer: {
        types: ['Files'],
        files: [file],
      },
    })

    // Overlay should be hidden after drop
    expect(queryByText('Drop files to attach')).toBeNull()

    // addFiles should have been called with the file
    expect(addFilesMock).toHaveBeenCalled()
    const calledFiles = addFilesMock.mock.calls[0][0] as File[]
    expect(calledFiles.length).toBe(1)
    expect(calledFiles[0].name).toBe('hello.txt')
  })

  it('accepts a drop anywhere in the window, not only on the chat column', () => {
    const { container, queryByText } = render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    // The app shell around the header, sidebar, chat and dock.
    const shell = container.querySelector<HTMLElement>('.mobile-safe-shell')
    expect(shell).not.toBeNull()
    if (!shell) return
    expect(shell.hasAttribute('data-file-drop-zone')).toBe(true)

    fireEvent.dragEnter(shell, { dataTransfer: { types: ['Files'] } })
    expect(queryByText('Drop files to attach')).not.toBeNull()

    const file = new File(['hi'], 'notes.md', { type: 'text/markdown' })
    fireEvent.drop(shell, { dataTransfer: { types: ['Files'], files: [file] } })

    expect(queryByText('Drop files to attach')).toBeNull()
    expect((addFilesMock.mock.calls[0][0] as File[])[0].name).toBe('notes.md')
  })

  it('leaves drops to the stray-drop guard while a maximized dock covers the chat', async () => {
    try {
      const { container, queryByText } = render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
      fireEvent.click(screen.getByRole('button', { name: 'Toggle workspace panel' }))
      await screen.findByTestId('coding-workspace-panel')
      // Closing the dock resets maximize, so maximize once it is open.
      await act(async () => { useLayoutStore.setState({ dockMaximized: true }) })

      const shell = container.querySelector<HTMLElement>('.mobile-safe-shell')
      if (!shell) throw new Error('shell missing')
      expect(shell.hasAttribute('data-file-drop-zone')).toBe(false)
      fireEvent.dragEnter(shell, { dataTransfer: { types: ['Files'] } })
      expect(queryByText('Drop files to attach')).toBeNull()
    } finally {
      act(() => { useLayoutStore.setState({ dockMaximized: false }) })
    }
  })
})
