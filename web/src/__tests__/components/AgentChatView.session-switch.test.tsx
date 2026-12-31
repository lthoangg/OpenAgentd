import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'
import { QueryClient } from '@tanstack/react-query'
import { AgentChatView } from '@/components/AgentChatView'
import { agentStoreModule, chatAgentState, mockChatViewModules, resolvingSession } from '@/__tests__/helpers/chatview/chat-view-mocks'

let agentsLoading = false
let healthError = false
let workspaceTree: unknown = undefined
const setValueMock = mock(() => {})
const setFilesMock = mock(() => {})
const navigateMock = mock((_options: unknown) => Promise.resolve())

mock.module('@/components/PendingMessageQueue', () => ({ PendingMessageQueue: () => <div data-testid="pending-queue" /> }))
// The header's props, so a test can follow what it is given (the parent link).
let headerProps: { parentSessionId?: string | null; onOpenParent?: () => void } = {}
mockChatViewModules({
  '@tanstack/react-router': () => ({
    useNavigate: () => navigateMock,
  }),
  '@tanstack/react-query': () => ({
    QueryClient,
    useQueryClient: () => ({}),
    useQuery: (options: { queryKey?: readonly unknown[] }) => ({
      data: options?.queryKey?.[0] === 'coding-workspace-tree' ? workspaceTree : undefined,
      isLoading: false,
    }),
    useInfiniteQuery: () => ({ data: undefined, isLoading: false }),
    QueryClientProvider: ({ children }: { children: unknown }) => children,
  }),
  '@/queries': () => ({
    useProvidersQuery: () => ({ data: { providers: [] } }),
    useHealthQuery: () => ({ isSuccess: !healthError, isError: healthError }),
  }),
  '@/queries/useAgentsQuery': () => ({
    useAgentsQuery: () => agentsLoading
      ? { data: undefined, isLoading: true }
      : { data: { agents: [{ name: 'code', capabilities: undefined }] }, isLoading: false },
  }),
  '@/components/AgentView': () => ({
    AgentView: ({ jumpToLatestInComposer }: { jumpToLatestInComposer?: boolean }) => (
      <div data-testid="transcript" data-composer-tray={jumpToLatestInComposer ? '' : undefined} />
    ),
  }),
  '@/components/AgentChatView/AgentChatHeader': () => ({
    AgentChatHeader: (props: typeof headerProps) => {
      headerProps = props
      return null
    },
  }),
})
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
  const state = chatAgentState({ sessionId: null as string | null, parentSessionId: null as string | null, _workspace: null as string | null })
  return agentStoreModule(Object.assign(state, resolvingSession(state)), { subscribe: true })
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
  it('keeps the session and a disabled composer while the next session\'s workspace is looked up', () => {
    useAgentStore.setState({ sessionId: 'session-a', _workspace: '/repo/a' })
    render(<AgentChatView sessionId="session-b" workspace={null} sessionLoading />)

    expect(screen.getByTestId('transcript')).toBeTruthy()
    expect(screen.getByTestId('composer').hasAttribute('data-disabled')).toBe(true)
    expect(screen.queryByRole('status', { name: 'Opening session…' })).toBeNull()
  })

  it('shows the conversation outline when there is no session to keep on screen', () => {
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

  it('keeps the session while another workspace\'s agents load', () => {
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
    // Words only: no icon chip above the title.
    expect(screen.getByRole('heading', { name: 'Session not found' }).parentElement?.previousElementSibling).toBeNull()
    expect(screen.getByRole('button', { name: 'New session' })).toBeTruthy()
    expect(screen.queryByText('No workspace attached')).toBeNull()
  })

  // Desktop mockup 12.5: a dead link offered only a fresh start.
  it('also offers to find the session that was meant', () => {
    render(<AgentChatView sessionId="gone" workspace={null} sessionNotFound />)

    expect(screen.getByRole('button', { name: /^Find a session/ })).toBeTruthy()
  })

  it('does not say a workspace is missing while the one to open is looked up', () => {
    const { rerender } = render(<AgentChatView workspace={null} workspaceComing />)
    expect(screen.getByRole('status', { name: 'Opening workspace…' })).toBeTruthy()
    expect(screen.queryByText('No workspace attached')).toBeNull()

    rerender(<AgentChatView workspace={null} />)
    expect(screen.getByText('No workspace attached')).toBeTruthy()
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

  it('keeps the transcript of a session whose folder is gone, under a banner', async () => {
    workspaceTree = { repositories: [{ path: '/repo/gone', name: 'gone', worktrees: [], missing: true }], groups: [] }
    useAgentStore.setState({ sessionId: 'session-g', _workspace: '/repo/gone' })
    render(<AgentChatView sessionId="session-g" workspace="/repo/gone" />)

    expect(screen.getByTestId('transcript')).toBeTruthy()
    expect((await screen.findByText(/was moved or deleted/)).textContent).toContain('gone was moved or deleted')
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

  it('names the session that started a delegated one in the header, not above the composer, and opens it', () => {
    useAgentStore.setState({ sessionId: 'session-sub', parentSessionId: 'session-main', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-sub" workspace="/repo/b" />)

    expect(document.querySelector('[data-handled-by]')).toBeNull()
    expect(headerProps.parentSessionId).toBe('session-main')
    act(() => headerProps.onOpenParent?.())
    expect(navigateMock).toHaveBeenCalledWith({ to: '/$sessionId', params: { sessionId: 'session-main' } })
  })

  it('shows no Started by strip in a main session', () => {
    useAgentStore.setState({ sessionId: 'session-b', _workspace: '/repo/b' })
    render(<AgentChatView sessionId="session-b" workspace="/repo/b" />)

    expect(document.querySelector('[data-handled-by]')).toBeNull()
  })
})
