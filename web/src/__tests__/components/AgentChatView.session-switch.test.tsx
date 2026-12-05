import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { runOf } from '@/stores/useAgentStore/run-state'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { MODE_SETTLED } from '@/stores/useAgentStore/mode-switch-state'
import { REVERT_LIVE } from '@/stores/useAgentStore/revert-state'
import { NO_QUEUED_CHANGES } from '@/stores/useAgentStore/queued-message-state'

let agentsLoading = false
let healthError = false
let workspaceTree: unknown = undefined
const setValueMock = mock(() => {})
const setFilesMock = mock(() => {})
const navigateMock = mock((_options: unknown) => Promise.resolve())

mock.module('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}))

mock.module('@tanstack/react-query', () => ({
  QueryClient: class {},
  useQueryClient: () => ({}),
  useQuery: (options: { queryKey?: readonly unknown[] }) => ({
    data: options?.queryKey?.[0] === 'coding-workspace-tree' ? workspaceTree : undefined,
    isLoading: false,
  }),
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
  useHealthQuery: () => ({ isSuccess: !healthError, isError: healthError }),
}))
mock.module('@/queries/useCommandsQuery', () => ({ useCommandsQuery: () => ({ data: { commands: [] } }) }))
mock.module('@/queries/useSnippetsQuery', () => ({ useSnippetsQuery: () => ({ data: { snippets: [] } }) }))
mock.module('@/queries/useAgentsQuery', () => ({
  useAgentsQuery: () => agentsLoading
    ? { data: undefined, isLoading: true }
    : { data: { agents: [{ name: 'code', capabilities: undefined }] }, isLoading: false },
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
mock.module('@/components/AgentView', () => ({
  AgentView: ({ jumpToLatestInComposer }: { jumpToLatestInComposer?: boolean }) => (
    <div data-testid="transcript" data-composer-tray={jumpToLatestInComposer ? '' : undefined} />
  ),
}))
mock.module('@/components/PendingMessageQueue', () => ({ PendingMessageQueue: () => <div data-testid="pending-queue" /> }))
// The transcript (AgentView, mocked here) is the one place that draws the queue.
mock.module('@/components/WorkspaceInfoCard', () => ({ WorkspaceInfoCard: () => null, RecentSessionsList: () => null, ChatNote: () => null }))
mock.module('@/components/Sidebar', () => ({ Sidebar: () => null }))
mock.module('@/components/WorkspacePanel', () => ({ WorkspacePanel: () => null }))
// Stands in for the header: its lead button shows exactly when the view passes a handler.
mock.module('@/components/AgentChatView/AgentChatHeader', () => ({
  AgentChatHeader: ({ onOpenLead }: { onOpenLead?: () => void }) => (
    onOpenLead ? <button type="button" aria-label="Open the parent agent" onClick={onOpenLead} /> : null
  ),
}))
mock.module('@/components/AgentChatView/AgentChatPanels', () => ({ AgentChatPanels: () => null }))
mock.module('@/components/AgentChatView/useAgentCommands', () => ({ useAgentCommands: () => [] }))
mock.module('@/components/AgentChatView/usePaletteSwitchCommands', () => ({ usePaletteSwitchCommands: () => [] }))
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    { setValue: (value: string) => void; setFiles: (files: File[]) => void },
    { disabled?: boolean; aboveComposer?: React.ReactNode }
  >(function ComposerMock({ disabled, aboveComposer }, ref) {
    useImperativeHandle(ref, () => ({
      setValue: setValueMock,
      setFiles: setFilesMock,
    }))
    return <div data-testid="composer" data-disabled={disabled ? '' : undefined}>{aboveComposer}</div>
  }),
}))

mock.module('@/stores/useAgentStore', () => {
  const listeners = new Set<(next: typeof state, prev: typeof state) => void>()
  const state = {
    connectStream: () => null,
    disconnect: () => {},
    loadAgentStatus: async () => {},
    loadSession: async () => {},
    sendMessage: async () => {},
    beginResolvedSession: (sessionId: string | null) => { state.sessionId = sessionId },
    newSession: () => { state.sessionId = null },
    isEmptyIdleSession: () => false,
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
    sessionId: null as string | null,
    parentSessionId: null as string | null,
    sessionTitle: null,
    sessionModel: null,
    sessionThinkingLevel: null,
    sessionFastMode: false,
    leadName: 'lead',
    streamLink: linkOf(false),
    modeSwitch: MODE_SETTLED,
    revertState: REVERT_LIVE,
    queuedCancels: NO_QUEUED_CHANGES,
    _workspace: null as string | null,
  }
  return {
    useAgentStore: Object.assign(
      (selector: (draft: typeof state) => unknown) => selector(state),
      {
        getState: () => state,
        setState: (partial: Partial<typeof state>) => {
          const prev = { ...state }
          Object.assign(state, partial)
          for (const listener of listeners) listener(state, prev)
        },
        subscribe: (listener: (next: typeof state, prev: typeof state) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
    ),
  }
})

const { useAgentStore } = await import('@/stores/useAgentStore')

afterEach(cleanup)

beforeEach(() => {
  agentsLoading = false
  healthError = false
  workspaceTree = undefined
  navigateMock.mockClear()
  useAgentStore.setState({ sessionId: null, parentSessionId: null, _workspace: null })
})

describe('AgentChatView — switching sessions', () => {
  it('keeps the chat and a disabled composer while the next session\'s workspace is looked up', () => {
    useAgentStore.setState({ sessionId: 'session-a', _workspace: '/repo/a' })
    render(<AgentChatView sessionId="session-b" workspace={null} sessionLoading />)

    expect(screen.getByTestId('transcript')).toBeTruthy()
    expect(screen.getByTestId('composer').hasAttribute('data-disabled')).toBe(true)
    expect(screen.queryByRole('status', { name: 'Opening session…' })).toBeNull()
  })

  it('shows the conversation outline when there is no chat to keep on screen', () => {
    const { container } = render(<AgentChatView sessionId="session-b" workspace={null} sessionLoading />)

    const status = screen.getByRole('status', { name: 'Opening session…' })
    // Rulebook 10: the transcript's shape, not a spinner and a sentence.
    expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0)
    expect(container.querySelector('.animate-spin')).toBeNull()
    expect(screen.queryByText('Opening session…')).toBeNull()
    expect(screen.queryByTestId('transcript')).toBeNull()
    // No workspace yet, so no real composer: its place is drawn instead.
    expect(screen.queryByTestId('composer')).toBeNull()
    expect(container.querySelector('[data-opening-composer]')).toBeTruthy()
  })

  it('draws no composer placeholder where the composer will sit centred (a desktop draft)', () => {
    agentsLoading = true
    const { container } = render(<AgentChatView workspace="/repo/b" />)

    expect(screen.getByRole('status', { name: 'Opening workspace…' })).toBeTruthy()
    expect(container.querySelector('[data-opening-composer]')).toBeNull()
  })

  it('keeps the chat while another workspace\'s agents load', () => {
    agentsLoading = true
    useAgentStore.setState({ sessionId: 'session-b', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-b" workspace="/repo/b" />)

    expect(screen.getByTestId('transcript')).toBeTruthy()
    expect(screen.getByTestId('composer')).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Opening workspace…' })).toBeNull()
  })

  it('still shows the opening screen for the first workspace on launch', () => {
    agentsLoading = true
    render(<AgentChatView workspace="/repo/b" />)

    expect(screen.getByRole('status', { name: 'Opening workspace…' })).toBeTruthy()
  })

  it('says the session is not found instead of asking for a workspace', () => {
    render(<AgentChatView sessionId="gone" workspace={null} sessionNotFound />)

    expect(screen.getByText('Session not found')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'New session' })).toBeTruthy()
    expect(screen.queryByText('No workspace attached')).toBeNull()
  })

  // Desktop mockup 12.5: a dead link offered only a fresh start.
  it('also offers to find the session that was meant', () => {
    render(<AgentChatView sessionId="gone" workspace={null} sessionNotFound />)

    expect(screen.getByRole('button', { name: /^Find a session/ })).toBeTruthy()
  })

  // Opened with the server down, nothing could load, so the view knows no
  // workspace. Asking for one sends the user the wrong way.
  it('says the server is unreachable instead of asking for a workspace', () => {
    healthError = true
    render(<AgentChatView sessionId="session-x" workspace={null} />)

    expect(screen.getByText("Can't reach the server")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByText('No workspace attached')).toBeNull()
  })

  it('keeps the transcript of a session whose folder is gone, under a banner', () => {
    workspaceTree = { repositories: [{ path: '/repo/gone', name: 'gone', worktrees: [], missing: true }], groups: [] }
    useAgentStore.setState({ sessionId: 'session-g', _workspace: '/repo/gone' })
    render(<AgentChatView sessionId="session-g" workspace="/repo/gone" />)

    expect(screen.getByTestId('transcript')).toBeTruthy()
    expect(screen.getByText(/was moved or deleted/).textContent).toContain('gone was moved or deleted')
    expect(screen.getByRole('button', { name: 'Open workspace…' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hide from sidebar' })).toBeTruthy()
  })

  it('shows no folder banner while the folder exists', () => {
    workspaceTree = { repositories: [{ path: '/repo/b', name: 'b', worktrees: [] }], groups: [] }
    useAgentStore.setState({ sessionId: 'session-b', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-b" workspace="/repo/b" />)

    expect(screen.queryByText(/was moved or deleted/)).toBeNull()
  })

  it("does not hand a main session's message queue to the composer's tray", () => {
    useAgentStore.setState({ sessionId: 'session-b', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-b" workspace="/repo/b" />)

    // The queue belongs to the transcript (AgentView), which is mocked here:
    // neither the composer nor the chat shell may draw one.
    expect(screen.getByTestId('composer').querySelector('[data-testid="pending-queue"]')).toBeNull()
    expect(screen.queryByTestId('pending-queue')).toBeNull()
    // The composer still carries the jump-to-latest chip.
    expect(screen.getByTestId('transcript').hasAttribute('data-composer-tray')).toBe(true)
  })

  it("gives a delegated session a composer of its own, carrying the jump chip, and still no queue", () => {
    useAgentStore.setState({ sessionId: 'session-sub', parentSessionId: 'session-main', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-sub" workspace="/repo/b" />)

    expect(screen.getByTestId('composer')).toBeTruthy()
    expect(screen.queryByTestId('pending-queue')).toBeNull()
    expect(screen.getByTestId('transcript').hasAttribute('data-composer-tray')).toBe(true)
  })

  it("says above the composer which session started a delegated one, and opens it", () => {
    useAgentStore.setState({ sessionId: 'session-sub', parentSessionId: 'session-main', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-sub" workspace="/repo/b" />)

    expect(document.querySelector('[data-handled-by="session-main"]')?.textContent).toContain('Started by')
    fireEvent.click(screen.getByRole('button', { name: 'Open the session that started this' }))
    expect(navigateMock).toHaveBeenCalledWith({ to: '/$sessionId', params: { sessionId: 'session-main' } })
  })

  it("gives a delegated session's header a way back to its sender", () => {
    useAgentStore.setState({ sessionId: 'session-sub', parentSessionId: 'session-main', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-sub" workspace="/repo/b" />)

    fireEvent.click(screen.getByRole('button', { name: 'Open the parent agent' }))
    expect(navigateMock).toHaveBeenCalledWith({ to: '/$sessionId', params: { sessionId: 'session-main' } })
  })

  it('offers no lead button in a main session', () => {
    useAgentStore.setState({ sessionId: 'session-b', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-b" workspace="/repo/b" />)

    expect(screen.queryByRole('button', { name: 'Open the parent agent' })).toBeNull()
    expect(document.querySelector('[data-handled-by]')).toBeNull()
  })
})
