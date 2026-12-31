import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup } from '@testing-library/react'
import { mockCockpitSurroundings, renderLayout as renderAppLayout } from '@/__tests__/helpers/rest/cockpit'

// The route the layout reads: mutated by the tests, then re-rendered.
let params: Record<string, string> = {}
let search: { workspace?: string } = {}
const navigate = mock((..._args: unknown[]) => {})

mock.module('@tanstack/react-router', () => ({
  Outlet: () => null,
  useParams: () => params,
  useSearch: () => search,
  useNavigate: () => navigate,
  useLocation: ({ select }: { select: (location: { pathname: string; search: { workspace?: string } }) => unknown }) =>
    select({ pathname: '/', search }),
}))

const chatViewProps: Array<{ sessionId?: string; workspace: string | null; sessionLoading: boolean; workspaceComing?: boolean }> = []
mock.module('@/components/AgentChatView', () => ({
  AgentChatView: (props: { sessionId?: string; workspace: string | null; sessionLoading: boolean; workspaceComing?: boolean }) => {
    chatViewProps.push(props)
    return null
  },
}))

mock.module('@/components/Sidebar/workspace', () => ({ latestTopLevelSession: async () => null }))
await mockCockpitSurroundings()

const { useAgentStore } = await import('@/stores/useAgentStore')
const { AppLayout } = await import('@/routes/cockpit')

const renderLayout = () => renderAppLayout(AppLayout)

afterEach(cleanup)

beforeEach(() => {
  params = {}
  search = {}
  navigate.mockClear()
  chatViewProps.length = 0
  useAgentStore.setState({ sessionId: null })
})

describe('AppLayout draft → session hand-off', () => {
  it('keeps the draft folder when the first message swaps the URL for the new session', () => {
    search = { workspace: '/repo' }
    const { rerender } = renderLayout()
    expect(chatViewProps.at(-1)).toMatchObject({ workspace: '/repo', sessionLoading: false })

    // POST /agent/chat answered: the store adopts the new id.
    act(() => useAgentStore.setState({ sessionId: 'new-id' }))
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ to: '/$sessionId', params: { sessionId: 'new-id' } }))

    // The router lands on /new-id before the session list or getSession knows it.
    params = { sessionId: 'new-id' }
    search = {}
    rerender()

    expect(chatViewProps.at(-1)).toMatchObject({ sessionId: 'new-id', workspace: '/repo', sessionLoading: false })
  })

  it('still waits for getSession on a session it did not adopt', () => {
    params = { sessionId: 'other-id' }
    renderLayout()
    expect(chatViewProps.at(-1)).toMatchObject({ sessionId: 'other-id', workspace: null, sessionLoading: true })
  })

  it('waits for the workspace of a bare address, and never for one it names', () => {
    renderLayout()
    expect(chatViewProps.at(-1)).toMatchObject({ workspace: null, workspaceComing: true })
    cleanup()

    search = { workspace: '/repo' }
    renderLayout()
    expect(chatViewProps.at(-1)).toMatchObject({ workspace: '/repo', workspaceComing: false })
  })
})
