/**
 * A phone's chat view is a navigation stack: the sidebar is the Sessions
 * screen underneath, the chat (header and all) is pushed over it, and the
 * header's ‹ goes back up to Sessions. Under Sessions is the Servers screen
 * (a second stack, Sessions and the chat its page): ‹ Servers and a swipe
 * from the left edge on Sessions go down to it, while a swipe on a pushed
 * chat still only goes back to Sessions. Desktop keeps the sidebar beside
 * the chat. The route decides which is on top (routes/cockpit.tsx).
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, fireEvent, screen } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import type React from 'react'
import { AgentChatView } from '@/components/AgentChatView'
import { runOf } from '@/stores/useAgentStore/run-state'
import { linkOf } from '@/stores/useAgentStore/link-state'
import { MODE_SETTLED } from '@/stores/useAgentStore/mode-switch-state'
import { REVERT_LIVE } from '@/stores/useAgentStore/revert-state'
import { NO_QUEUED_CHANGES } from '@/stores/useAgentStore/queued-message-state'

let centerWidth = 1200
mock.module('@/hooks/use-element-width', () => ({
  useElementWidthSelect: <T,>(_ref: unknown, select: (width: number) => T) => select(centerWidth),
  useElementWidth: () => centerWidth,
}))

const setValueMock = mock(() => {})
const setFilesMock = mock(() => {})
const addFilesMock = mock(() => {})
const addDesignFeedbackMock = mock((_feedback: unknown) => {})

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
let serverConnected = true
mock.module('@/queries', () => ({
  useProvidersQuery: () => ({ data: { providers: [] } }),
  useHealthQuery: () => ({ isSuccess: serverConnected }),
}))
mock.module('@/queries/useCommandsQuery', () => ({ useCommandsQuery: () => ({ data: { commands: [] } }) }))
mock.module('@/queries/useSnippetsQuery', () => ({ useSnippetsQuery: () => ({ data: { snippets: [] } }) }))
mock.module('@/queries/useAgentsQuery', () => ({
  useAgentsQuery: () => ({ data: { agents: [{ name: 'code', capabilities: undefined }] }, isLoading: false }),
}))
mock.module('@/queries/useFileRefsQuery', () => ({ useFileRefsQuery: () => ({ refs: [] }) }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => true }))
mock.module('@/hooks/use-platform', () => ({ usePlatform: () => ({ isMacOverlay: false, os: 'ios' }), getPlatform: () => ({ isMacOverlay: false, os: 'ios' }) }))
mock.module('@/hooks/use-tauri-drag', () => ({ useTauriDrag: () => ({}) }))
mock.module('@/hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: () => {} }))
mock.module('@/stores/useUIStore', () => {
  const ui = {
    schedulerOpen: false,
    runPickerOpen: false,
    toggleScheduler: () => {},
    toggleRunPicker: () => {},
    closeScheduler: () => {},
    closeRunPicker: () => {},
    closePalette: () => {},
    closeQuickOpen: () => {},
  }
  return {
    useUIStore: Object.assign((selector: (state: Record<string, unknown>) => unknown) => selector(ui), { getState: () => ui }),
  }
})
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
mock.module('@/components/AgentView', () => ({ AgentView: () => <button type="button">Transcript content</button> }))
mock.module('@/components/WorkspaceInfoCard', () => ({ WorkspaceInfoCard: () => null, RecentSessionsList: () => null, ChatNote: () => null }))
// The sidebar is the Sessions screen on a phone: record how it is asked to render.
mock.module('@/components/Sidebar', () => ({
  Sidebar: ({ page, mobileOpen, onOpenServers }: { page?: boolean; mobileOpen?: boolean; onOpenServers?: () => void }) => (
    <nav data-testid="sessions" data-page={String(Boolean(page))} data-open={String(Boolean(mobileOpen))}>
      {onOpenServers && <button type="button" onClick={onOpenServers}>Back to Servers</button>}
    </nav>
  ),
}))
mock.module('@/components/phone/LazyServersScreen', () => ({
  ServersScreen: ({ active, onOpenSessions }: { active: boolean; onOpenSessions: () => void }) => (
    <section data-testid="servers" data-active={String(active)}>
      <button type="button" onClick={onOpenSessions}>Open sessions</button>
    </section>
  ),
}))
mock.module('@/components/WorkspacePanel', () => ({
  WorkspacePanel: ({ onClose, open, onSendPreviewComments }: { onClose: () => void; open?: boolean; onSendPreviewComments?: (feedback: unknown) => void }) => (
    <aside data-testid="coding-workspace-panel" data-open={String(Boolean(open))}>
      <button type="button" onClick={onClose}>Close workspace panel</button>
      <button type="button" onClick={() => onSendPreviewComments?.({ where: 'http://localhost:5173/', items: [] })}>Send preview comments</button>
    </aside>
  ),
}))
mock.module('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="presence-boundary">{children}</div>
  ),
}))
mock.module('@/components/AgentChatView/AgentChatHeader', () => ({
  AgentChatHeader: ({ onWorkspaceFiles, onBack }: { onWorkspaceFiles: () => void; onBack?: () => void }) => (
    <header>
      {onBack && <button type="button" onClick={onBack}>Back to Sessions</button>}
      <button type="button" onClick={onWorkspaceFiles}>Toggle workspace panel</button>
    </header>
  ),
}))
mock.module('@/components/AgentChatView/AgentChatPanels', () => ({ AgentChatPanels: () => null }))
mock.module('@/components/AgentChatView/useAgentCommands', () => ({ useAgentCommands: () => [] }))
mock.module('@/components/AgentChatView/usePaletteSwitchCommands', () => ({ usePaletteSwitchCommands: () => [] }))
mock.module('@/components/composer/Composer', () => ({
  Composer: forwardRef<
    { setValue: (value: string) => void; setFiles: (files: File[]) => void; addFiles: (files: File[]) => void; addDesignFeedback: (feedback: unknown) => void; focus: () => void },
    unknown
  >(function ComposerMock(_, ref) {
    useImperativeHandle(ref, () => ({
      setValue: setValueMock,
      setFiles: setFilesMock,
      addFiles: addFilesMock,
      addDesignFeedback: addDesignFeedbackMock,
      focus: () => {},
    }))
    return <textarea aria-label="Message input" />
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
  centerWidth = 1200
})

const stack = () => document.querySelector('[data-phone-stack]')
const pageLayer = () => document.querySelector('[data-phone-stack-page]') as HTMLElement
const rootLayer = () => document.querySelector('[data-phone-stack-root]') as HTMLElement

describe('the phone navigation stack', () => {
  it('shows Sessions on top with the chat waiting under it', () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" phoneStack={{ atSessions: true, onBack: () => {} }} />)
    expect(stack()).not.toBeNull()
    const sessions = screen.getByTestId('sessions')
    expect(sessions.dataset.page).toBe('true')
    expect(sessions.dataset.open).toBe('true')
    expect(rootLayer().contains(sessions)).toBe(true)
    expect(pageLayer().hasAttribute('inert')).toBe(true)
  })

  it('pushes the chat over Sessions, whose list is closed to touch', () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" phoneStack={{ atSessions: false, onBack: () => {} }} />)
    expect(pageLayer().hasAttribute('inert')).toBe(false)
    expect(pageLayer().contains(screen.getByRole('textbox', { name: 'Message input' }))).toBe(true)
    expect(screen.getByTestId('sessions', { exact: true }).dataset.open).toBe('false')
  })

  it('goes back up to Sessions from the header', () => {
    const onBack = mock(() => {})
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" phoneStack={{ atSessions: false, onBack }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Back to Sessions' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('returns to the chat after Browser comments are sent to the agent', async () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" phoneStack={{ atSessions: false, onBack: () => {} }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Toggle workspace panel' }))
    expect((await screen.findByTestId('coding-workspace-panel')).dataset.open).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Send preview comments' }))
    // The comments are in the message box, which is the chat's: go there.
    expect(addDesignFeedbackMock).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('coding-workspace-panel').dataset.open).toBe('false')
  })

  it('keeps the sidebar beside the chat without a stack', () => {
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" />)
    expect(stack()).toBeNull()
    expect(screen.getByTestId('sessions').dataset.page).toBe('false')
    expect(screen.queryByRole('button', { name: 'Back to Sessions' })).toBeNull()
  })
})

describe('the Servers level under Sessions', () => {
  const stacks = () => Array.from(document.querySelectorAll('[data-phone-stack]')) as HTMLElement[]
  /** A layer of a stack, not of the one nested in it. */
  const layerOf = (stackEl: HTMLElement, kind: 'root' | 'page') =>
    Array.from(stackEl.children).find((child) => child.hasAttribute(`data-phone-stack-${kind}`)) as HTMLElement
  const edgeSwipe = (el: Element) => {
    fireEvent.touchStart(el, { touches: [{ clientX: 5, clientY: 300 }] })
    fireEvent.touchMove(el, { touches: [{ clientX: 40, clientY: 302 }] })
    fireEvent.touchMove(el, { touches: [{ clientX: 700, clientY: 305 }] })
    fireEvent.touchEnd(el, { touches: [] })
  }
  const levels = (props: { atSessions: boolean; atServers: boolean }) => {
    const handlers = { onBack: mock(() => {}), onBackToServers: mock(() => {}), onOpenSessions: mock(() => {}) }
    render(<AgentChatView sessionId="test-session" workspace="/repo/project" phoneStack={{ ...props, ...handlers }} />)
    return handlers
  }

  it('puts Servers under Sessions, Sessions and the chat its page', () => {
    levels({ atSessions: true, atServers: true })
    const [outer, inner] = stacks()
    expect(stacks()).toHaveLength(2)
    expect(layerOf(outer, 'root').contains(screen.getByTestId('servers'))).toBe(true)
    expect(layerOf(outer, 'page').contains(inner)).toBe(true)
    expect(screen.getByTestId('servers').dataset.active).toBe('true')
    // Servers on top: Sessions and the chat are closed to touch.
    expect(layerOf(outer, 'page').hasAttribute('inert')).toBe(true)
  })

  it('goes up to Sessions from Servers, and down again with ‹ Servers', () => {
    const { onOpenSessions } = levels({ atSessions: true, atServers: true })
    fireEvent.click(screen.getByRole('button', { name: 'Open sessions' }))
    expect(onOpenSessions).toHaveBeenCalledTimes(1)
    cleanup()

    const next = levels({ atSessions: true, atServers: false })
    fireEvent.click(screen.getByRole('button', { name: 'Back to Servers' }))
    expect(next.onBackToServers).toHaveBeenCalledTimes(1)
  })

  it('swipes from Sessions down to Servers', () => {
    const { onBack, onBackToServers } = levels({ atSessions: true, atServers: false })
    const [outer] = stacks()
    expect(layerOf(outer, 'root').hasAttribute('inert')).toBe(true)
    // One swipe away, Servers has its list loaded, so the swipe reveals it.
    expect(screen.getByTestId('servers').dataset.active).toBe('true')
    edgeSwipe(screen.getByTestId('sessions'))
    expect(onBackToServers).toHaveBeenCalledTimes(1)
    expect(onBack).not.toHaveBeenCalled()
  })

  const forwardSwipe = (el: Element) => {
    fireEvent.touchStart(el, { touches: [{ clientX: 300, clientY: 300 }] })
    fireEvent.touchMove(el, { touches: [{ clientX: 270, clientY: 302 }] })
    fireEvent.touchMove(el, { touches: [{ clientX: 10, clientY: 305 }] })
    fireEvent.touchEnd(el, { touches: [] })
  }

  it('swipes left from Servers up to Sessions while a server is connected', () => {
    serverConnected = true
    const { onOpenSessions } = levels({ atSessions: true, atServers: true })
    forwardSwipe(screen.getByTestId('servers'))
    expect(onOpenSessions).toHaveBeenCalledTimes(1)
  })

  it('rubber-bands the swipe from Servers when no server answers', () => {
    serverConnected = false
    try {
      const { onOpenSessions } = levels({ atSessions: true, atServers: true })
      forwardSwipe(screen.getByTestId('servers'))
      expect(onOpenSessions).not.toHaveBeenCalled()
    } finally {
      serverConnected = true
    }
  })

  it('swipes a pushed chat back to Sessions only, never on down to Servers', () => {
    const { onBack, onBackToServers } = levels({ atSessions: false, atServers: false })
    // Two levels down under a chat, Servers rests.
    expect(screen.getByTestId('servers').dataset.active).toBe('false')
    edgeSwipe(screen.getByRole('textbox', { name: 'Message input' }))
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(onBackToServers).not.toHaveBeenCalled()
  })
})
