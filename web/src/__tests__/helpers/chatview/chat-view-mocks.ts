/**
 * The modules an `AgentChatView` test stubs so the view mounts alone: queries,
 * platform hooks, stores, the API client and the child panels. Call
 * `mockChatViewModules` at the top level of a test file, before the code
 * under test runs, as an inline `mock.module` would be; pass a factory for
 * each module the file needs to drive itself.
 */
import { mock } from 'bun:test'
import { runOf } from '@/stores/useAgentStore/run-state'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { MODE_SETTLED } from '@/stores/useAgentStore/mode-switch-state'
import { REVERT_LIVE } from '@/stores/useAgentStore/revert-state'
import { NO_QUEUED_CHANGES } from '@/stores/useAgentStore/queued-message-state'

type Factory = () => unknown

/** What every chat view test stubs unless it passes its own factory. */
export const CHAT_VIEW_MODULES: Record<string, Factory> = {
  '@tanstack/react-router': () => ({
    useNavigate: () => mock(() => Promise.resolve()),
  }),
  '@tanstack/react-query': () => ({
    QueryClient: class {},
    useQueryClient: () => ({}),
    useQuery: () => ({ data: undefined, isLoading: false }),
    useInfiniteQuery: () => ({ data: undefined, isLoading: false }),
    QueryClientProvider: ({ children }: { children: unknown }) => children,
  }),
  '@/queries/useTodosQuery': () => ({ useTodosQuery: () => ({ data: { todos: [] } }) }),
  '@/queries/useSessionPlanQuery': () => ({
    useSessionPlanQuery: () => ({ data: { plan: null } }),
    useClearSessionPlanMutation: () => ({ mutate: () => {} }),
  }),
  '@/queries/useSessionGoalQuery': () => ({
    useSessionGoalQuery: () => ({ data: undefined }),
    useGoalActionMutation: () => ({ mutate: () => {} }),
    useGoalControls: () => undefined,
  }),
  '@/queries': () => ({ useProvidersQuery: () => ({ data: { providers: [] } }) }),
  '@/queries/useCommandsQuery': () => ({ useCommandsQuery: () => ({ data: { commands: [] } }) }),
  '@/queries/useSnippetsQuery': () => ({ useSnippetsQuery: () => ({ data: { snippets: [] } }) }),
  '@/queries/useAgentsQuery': () => ({
    useAgentsQuery: () => ({ data: { agents: [{ name: 'code', capabilities: undefined }] }, isLoading: false }),
  }),
  '@/queries/useFileRefsQuery': () => ({ useFileRefsQuery: () => ({ refs: [] }) }),
  '@/hooks/use-mobile': () => ({ useIsMobile: () => false }),
  '@/hooks/use-platform': () => ({ usePlatform: () => ({ isMacOverlay: false, os: 'linux' }) }),
  '@/hooks/use-tauri-drag': () => ({ useTauriDrag: () => ({}) }),
  '@/hooks/useKeyboardShortcuts': () => ({ useKeyboardShortcuts: () => {} }),
  '@/stores/useUIStore': () => ({
    useUIStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
      uiOverlay: { kind: 'none' },
      overlayRequest: { kind: 'none' },
      toggleScheduler: () => {},
      toggleRunPicker: () => {},
      closeScheduler: () => {},
      closeRunPicker: () => {},
    }),
  }),
  '@/stores/useToastStore': () => ({ useToastStore: () => ({ push: () => {} }) }),
  '@/stores/cache-invalidation-bridge': () => ({ prependSession: () => {}, prependWorkspaceSession: () => {} }),
  '@/api/client': () => ({
    listCodingWorkspaceFiles: async () => [],
    getCodingWorkspaceTree: async () => ({ repositories: [], groups: [] }),
    setCodingWorkspaceVisibility: async () => ({}),
    renderCommand: async () => ({ content: '' }),
    renderSnippet: async () => ({ content: '' }),
    resolveApiUrl: () => null,
    resolveSession: async () => ({ id: 'new-session', created: true }),
  }),
  '@/utils/workspace': () => ({
    saveLastWorkspace: () => {},
    removeWorkspace: () => {},
    workspaceLabel: (workspace: string) => workspace,
    sameWorkspacePath: (a: string, b: string) => a === b,
    getChatWorkspaceEntry: () => null,
    setChatWorkspaceEntry: () => {},
  }),
  '@/lib/tray': () => ({ setTraySession: () => {} }),
  '@/components/AgentView': () => ({ AgentView: () => null }),
  '@/components/Sidebar': () => ({ Sidebar: () => null }),
  '@/components/WorkspacePanel': () => ({ WorkspacePanel: () => null }),
  '@/components/AgentChatView/AgentChatHeader': () => ({ AgentChatHeader: () => null }),
  '@/components/AgentChatView/AgentChatPanels': () => ({ AgentChatPanels: () => null }),
  '@/components/AgentChatView/useAgentCommands': () => ({ useAgentCommands: () => [] }),
  '@/components/AgentChatView/usePaletteSwitchCommands': () => ({ usePaletteSwitchCommands: () => [] }),
}

/**
 * Stubs every module in `CHAT_VIEW_MODULES`, each of `overrides` in place of
 * its default, except the `real` ones, which the test runs unstubbed.
 */
export function mockChatViewModules(overrides: Record<string, Factory> = {}, { real = [] }: { real?: string[] } = {}) {
  for (const [path, factory] of Object.entries({ ...CHAT_VIEW_MODULES, ...overrides })) {
    if (!real.includes(path)) mock.module(path, factory)
  }
}

/** The agent store an idle chat view reads, with `extra` fields added or replaced. */
export function chatAgentState<E extends object = object>(extra?: E) {
  const base = {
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
    sessionId: 'test-session' as string | null,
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
  return Object.assign(base, extra) as Omit<typeof base, keyof E> & E
}

/**
 * The `@/stores/useAgentStore` module over `state`: a selector hook with
 * `getState` and `setState`. With `subscribe`, `setState` also tells the
 * listeners `subscribe` added, with the state before the change.
 */
export function agentStoreModule<S extends object>(state: S, { subscribe = false } = {}) {
  if (!subscribe) {
    return {
      useAgentStore: Object.assign((selector: (draft: S) => unknown) => selector(state), {
        getState: () => state,
        setState: (partial: Partial<S>) => Object.assign(state, partial),
      }),
    }
  }
  const listeners = new Set<(next: S, prev: S) => void>()
  return {
    useAgentStore: Object.assign((selector: (draft: S) => unknown) => selector(state), {
      getState: () => state,
      setState: (partial: Partial<S>) => {
        const prev = { ...state }
        Object.assign(state, partial)
        for (const listener of listeners) listener(state, prev)
      },
      subscribe: (listener: (next: S, prev: S) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }),
  }
}

/**
 * Store fields for a view that resolves and clears its session: resolving
 * writes the id into `state.sessionId`, a new session clears it.
 */
export function resolvingSession(state: { sessionId: string | null }) {
  return {
    beginResolvedSession: (sessionId: string | null) => { state.sessionId = sessionId },
    newSession: () => { state.sessionId = null },
    isEmptyIdleSession: () => false,
  }
}
