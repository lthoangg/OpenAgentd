/**
 * The session's work as the chat hands it around: its task list to the
 * header and the task panel, its plan to the panel (whose Clear asks the
 * server and says so when that fails), and a live goal to the header's
 * ring and the panel.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import type React from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { useSessionWork } from '@/components/AgentChatView/useSessionWork'
import type { SessionGoal } from '@/api/types'
import { runOf } from '@/stores/useAgentStore/run-state'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { MODE_SETTLED } from '@/stores/useAgentStore/mode-switch-state'
import { REVERT_LIVE } from '@/stores/useAgentStore/revert-state'
import { NO_QUEUED_CHANGES } from '@/stores/useAgentStore/queued-message-state'

const clears: string[] = []
let clearFails = false
const toasts: Array<{ title: string }> = []
let goal: SessionGoal | null = null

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
mock.module('@/queries/useTodosQuery', () => ({
  useTodosQuery: (sessionId: string | null) => ({ data: { todos: sessionId ? [{ task_id: 't1', content: 'Write the test', status: 'in_progress' }] : [] } }),
}))
mock.module('@/queries/useSessionPlanQuery', () => ({
  useSessionPlanQuery: () => ({ data: { plan: '# Ship it' } }),
  useClearSessionPlanMutation: () => ({
    mutate: (sessionId: string, options: { onError: (err: unknown) => void }) => {
      clears.push(sessionId)
      if (clearFails) options.onError(new Error('disk full'))
    },
  }),
}))
mock.module('@/queries/useSessionGoalQuery', () => ({
  useSessionGoalQuery: () => ({ data: goal ? { goal } : undefined }),
  useGoalActionMutation: () => ({ mutate: () => {} }),
  useGoalControls: () => undefined,
}))
mock.module('@/queries', () => ({ useProvidersQuery: () => ({ data: { providers: [] } }) }))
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
    uiOverlay: { kind: 'none' },
    overlayRequest: { kind: 'none' },
    toggleScheduler: () => {},
    toggleRunPicker: () => {},
    closeScheduler: () => {},
    closeRunPicker: () => {},
  }),
}))
// Selector-aware on purpose: components read this store as
// ``useToastStore((s) => s.push)``, so a mock that ignores the selector hands
// back the state object where a function is expected.
mock.module('@/stores/useToastStore', () => ({
  useToastStore: (selector: (s: { push: (toast: { title: string }) => void }) => unknown) => selector({ push: (toast) => { toasts.push(toast) } }),
}))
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
mock.module('@/components/Sidebar', () => ({ Sidebar: () => null }))
mock.module('@/components/WorkspacePanel', () => ({ WorkspacePanel: () => null }))
mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
mock.module('@/components/AgentChatView/AgentChatHeader', () => ({
  AgentChatHeader: () => <header data-testid="header">header</header>,
}))
mock.module('@/components/AgentChatView/AgentChatPanels', () => ({
  AgentChatPanels: () => <section data-testid="panels" />,
}))
mock.module('@/components/AgentChatView/useAgentCommands', () => ({ useAgentCommands: () => [] }))
mock.module('@/components/AgentChatView/usePaletteSwitchCommands', () => ({ usePaletteSwitchCommands: () => [] }))

// Stands in for the composer: a submit button that fires ``onSubmit`` exactly
// as the real bar does, plus the restore entry point under test.
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    Record<string, (...args: never[]) => void>,
    { onSubmit: (content: string, files?: File[], mentions?: string[]) => void | Promise<void> }
  >(function ComposerMock({ onSubmit }, ref) {
    useImperativeHandle(ref, () => ({
      focus: () => {},
      setValue: () => {},
      appendValue: () => {},
      insertText: () => {},
      setFiles: () => {},
      addFiles: () => {},
      restoreLastSubmission: () => {},
    }))
    return (
      <button type="button" onClick={() => void onSubmit('hello team')}>
        submit
      </button>
    )
  }),
}))

mock.module('@/stores/useAgentStore', () => {
  const state = {
    connectStream: () => null,
    disconnect: () => {},
    loadAgentStatus: async () => {},
    loadSession: async () => {},
    sendMessage: async () => true,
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

const activeGoal: SessionGoal = {
  id: 'g1',
  session_id: 'test-session',
  objective: 'Make the suite green',
  status: 'active',
  pause_reason: null,
  detail: null,
  max_turns: 10,

  turns_used: 1,
  tokens_used: 100,
  active_seconds: 30,
  rejected_claims: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ended_at: null,
}

afterEach(cleanup)
beforeEach(() => {
  clears.length = 0
  toasts.length = 0
  clearFails = false
  goal = null
})

describe("AgentChatView and the session's work", () => {
  // The task list no longer goes to a header button or a popover: it stays
  // in the thread. The plan reaches the canvas; Clear plan goes through here.
  it('renders the chat without handing the task list to the header or the panels', () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    expect(screen.getByTestId('header').textContent).toBe('header')
    expect(screen.getByTestId('panels')).toBeTruthy()
  })

  it("reads the session's tasks, plan and goal, and clears the plan on the server", () => {
    goal = activeGoal
    const { result } = renderHook(() => useSessionWork({ sessionId: 'test-session', workspace: '/repo/project', handleOpenResult: () => {} }))
    expect(result.current.todos.map((t) => t.content)).toEqual(['Write the test'])
    expect(String(result.current.plan)).toBe('# Ship it')
    expect(result.current.goal?.objective).toBe('Make the suite green')
    act(() => result.current.handleClearPlan())
    expect(clears).toEqual(['test-session'])
    expect(toasts).toEqual([])
  })

  it('says so when the plan could not be cleared', () => {
    clearFails = true
    const { result } = renderHook(() => useSessionWork({ sessionId: 'test-session', workspace: '/repo/project', handleOpenResult: () => {} }))
    act(() => result.current.handleClearPlan())
    expect(toasts.map((t) => t.title)).toEqual(["Couldn't clear the plan"])
  })

  it('opens the Result tab once when a check ends, never for where a session already was', () => {
    const opens: string[] = []
    goal = { ...activeGoal, status: 'achieved' }
    const { rerender } = renderHook(({ id }) => useSessionWork({ sessionId: id, workspace: '/repo/project', handleOpenResult: () => opens.push(id) }), { initialProps: { id: 'test-session' } })
    // Opened on a goal already met: nothing opens.
    expect(opens).toEqual([])

    goal = activeGoal
    rerender({ id: 'other-session' })
    expect(opens).toEqual([])
    goal = { ...activeGoal, rejected_claims: 1 }
    rerender({ id: 'other-session' })
    expect(opens).toEqual(['other-session'])
    rerender({ id: 'other-session' })
    expect(opens).toEqual(['other-session'])
    goal = { ...activeGoal, status: 'achieved', rejected_claims: 1 }
    rerender({ id: 'other-session' })
    expect(opens).toEqual(['other-session', 'other-session'])
  })
})
