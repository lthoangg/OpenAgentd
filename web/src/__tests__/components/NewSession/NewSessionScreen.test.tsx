import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { CodingWorkspaceTreeResponse, SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'

const navigate = mock((..._args: unknown[]) => {})
mock.module('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import {
  NewSessionScreen,
} from '@/components/NewSession/NewSessionScreen'

const realFetch = globalThis.fetch
const REPO = '/work/openagentd'
const CHAT = { path: '/home/user', name: 'Chat' }

const tree: CodingWorkspaceTreeResponse = {
  repositories: [
    { path: REPO, name: 'openagentd', worktrees: [{ path: '/wt/sidebar', name: 'wt-sidebar', managed: true }] },
    { path: '/work/web-landing', name: 'web-landing', worktrees: [] },
    { path: '/work/agent-sdk', name: 'agent-sdk', worktrees: [] },
  ],
  chat: CHAT,
}

function session(id: string, title: string, workspace: string, extra: Partial<SessionResponse> = {}): SessionResponse {
  const at = new Date().toISOString()
  return { id, title, workspace, agent_name: 'code', created_at: at, updated_at: at, ...extra }
}

const page = (data: SessionResponse[]) => ({ pages: [{ data, has_more: false, next_cursor: null }], pageParams: [null] })

function renderScreen({
  workspace = REPO,
  isChat = false,
  isMobile = false,
  leaving = false,
  composerPlaceholderHeight,
  here = [],
  everywhere = [],
  phone = false,
  anyChat,
}: {
  workspace?: string
  isChat?: boolean
  isMobile?: boolean
  leaving?: boolean
  composerPlaceholderHeight?: number
  here?: SessionResponse[]
  everywhere?: SessionResponse[]
  phone?: boolean
  /** Whether any chat exists (the starters); ``undefined``: not known yet. */
  anyChat?: boolean
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.coding.tree(), tree)
  // A repository with a branch: the screen must still not show it, nor ask for it.
  client.setQueryData(queryKeys.coding.status(workspace), { is_git_repo: true, branch: 'main' })
  client.setQueryData(queryKeys.session.sessions.workspace(workspace, 'activity'), page(here))
  client.setQueryData(queryKeys.session.sessions.everywhere('activity'), page(everywhere))
  if (anyChat !== undefined) client.setQueryData(queryKeys.session.sessions.exists(), { data: anyChat ? [session('x', 'Any', REPO)] : [], has_more: false, next_cursor: null })
  const onSelectWorkspace = mock((..._args: unknown[]) => {})
  const onOpenFolder = mock(() => {})
  const onStarter = mock((..._args: unknown[]) => {})
  render(
    <QueryClientProvider client={client}>
      <NewSessionScreen
        workspace={workspace}
        workspaceName={isChat ? 'Chat' : workspace.split('/').pop()!}
        isChat={isChat}
        chatWorkspace={CHAT}
        // As AgentChatView does: the composer sits here on desktop only.
        composer={isMobile || leaving ? null : <textarea aria-label="Composer" />}
        isMobile={isMobile}
        phone={phone}
        leaving={leaving}
        composerPlaceholderHeight={composerPlaceholderHeight}
        onSelectWorkspace={onSelectWorkspace}
        onOpenFolder={onOpenFolder}
        onStarter={onStarter}
      />
    </QueryClientProvider>,
  )
  return { onSelectWorkspace, onOpenFolder, onStarter }
}

beforeEach(() => {
  globalThis.fetch = mock(() => new Promise<Response>(() => {})) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  navigate.mockClear()
  globalThis.fetch = realFetch
})

describe('NewSessionScreen', () => {
  it('is just the composer under "<project> on <computer>": no heading, no Continue', () => {
    renderScreen({ here: [session('s1', 'Earlier work', REPO)], everywhere: [session('s1', 'Earlier work', REPO)] })
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(screen.queryByText('Continue')).toBeNull()
    expect(screen.queryByText('Earlier work')).toBeNull()
    expect(screen.getByRole('button', { name: 'Project: openagentd. Change project' }).textContent).toBe('openagentd')
    // The computer is a label, not a button.
    expect(screen.getByText(/^on /).tagName).not.toBe('BUTTON')
    // Mid-sentence, "This computer" and "This server" read lower case.
    expect(screen.getByText(/^on /).textContent).toMatch(/^on this (?:computer|server)$/)
    expect(screen.getByRole('textbox', { name: 'Composer' })).toBeTruthy()
    expect(screen.queryByText('main')).toBeNull()
  })

  it('on a phone: the project and computer above, the composer docked below', () => {
    renderScreen({ isMobile: true, phone: true })
    expect(screen.getByRole('button', { name: 'Project: openagentd. Change project' })).toBeTruthy()
    expect(screen.getByText(/^on /)).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Composer' })).toBeNull()
  })

  it('does not fetch the git status: nothing here shows it', async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    // Mount with a cold cache for this workspace's status.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(queryKeys.coding.tree(), tree)
    render(
      <QueryClientProvider client={client}>
        <NewSessionScreen
          workspace={REPO}
          workspaceName="openagentd"
          isChat={false}
          chatWorkspace={CHAT}
          isMobile={false}
          onSelectWorkspace={() => {}}
          onOpenFolder={() => {}}
        />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(0))
    const urls = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(urls.some((url) => url.includes('/workspace/status'))).toBe(false)
  })

  it('says when the folders could not load, with Retry, instead of showing none', async () => {
    const user = userEvent.setup()
    let fail = true
    globalThis.fetch = mock((input: unknown) => {
      if (String(input).includes('/agent/workspace/tree')) {
        return Promise.resolve(fail ? new Response('{"detail":"boom"}', { status: 500 }) : Response.json(tree))
      }
      return new Promise<Response>(() => {})
    }) as unknown as typeof fetch
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <NewSessionScreen workspace={REPO} workspaceName="openagentd" isChat={false} chatWorkspace={CHAT} isMobile={false} onSelectWorkspace={() => {}} onOpenFolder={() => {}} />
      </QueryClientProvider>,
    )

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load folders.")
    // The picker still opens, so Open workspace… stays in reach.
    expect(screen.getByRole('button', { name: 'Project: openagentd. Change project' })).toBeTruthy()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('offers three starters before the very first chat; one only fills the composer', async () => {
    const user = userEvent.setup()
    const { onStarter } = renderScreen({ anyChat: false })
    const starters = screen.getByRole('list', { name: 'Starters' })
    expect(within(starters).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Explain how this project is laid outread only',
      'Find and fix a failing test',
      'Set up instructions for the agent/init',
    ])
    await user.click(within(starters).getByRole('button', { name: /Set up instructions/ }))
    expect(onStarter).toHaveBeenCalledWith(expect.objectContaining({ text: '/init' }))
  })

  it('hides the starters once any chat exists, and until that is known', () => {
    renderScreen({ anyChat: true })
    expect(screen.queryByRole('list', { name: 'Starters' })).toBeNull()
    cleanup()
    renderScreen({ anyChat: undefined })
    expect(screen.queryByRole('list', { name: 'Starters' })).toBeNull()
  })

  it('shows the starters on a phone too, before the first chat', () => {
    renderScreen({ isMobile: true, phone: true, anyChat: false })
    expect(screen.getByRole('list', { name: 'Starters' })).toBeTruthy()
  })

  it('hosts the composer when centered, with no hint line under it', () => {
    renderScreen()
    expect(screen.getByRole('textbox', { name: 'Composer' })).toBeTruthy()
    expect(screen.queryByLabelText('Shortcuts')).toBeNull()
    expect(screen.queryByText(/for commands/)).toBeNull()
    expect(screen.queryByText(/Start typing/)).toBeNull()
  })

  it('fades out as an inert copy that holds the composer’s place while leaving', () => {
    renderScreen({ leaving: true, composerPlaceholderHeight: 96, anyChat: false })
    const leaving = screen.getByTestId('new-session-screen-leaving')
    expect(leaving.getAttribute('aria-hidden')).toBe('true')
    expect(leaving.hasAttribute('inert')).toBe(true)
    expect(screen.queryByTestId('new-session-screen')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Composer' })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Starters' })).toBeNull()
    const placeholder = leaving.querySelector('[data-composer-placeholder]') as HTMLElement | null
    expect(placeholder?.style.height).toBe('96px')
  })
})


describe('WorkspacePicker', () => {
  it('filters folders and picks one with the keyboard', async () => {
    const user = userEvent.setup()
    const { onSelectWorkspace } = renderScreen()
    await user.click(screen.getByRole('button', { name: 'Project: openagentd. Change project' }))

    const listbox = await screen.findByRole('listbox', { name: 'Projects' })
    expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Chat',
      'openagentd',
      'wt-sidebar',
      'web-landing',
      'agent-sdk',
      'Open workspace…',
    ])
    expect(within(listbox).getByRole('option', { name: 'openagentd' }).getAttribute('aria-selected')).toBe('true')

    await user.type(screen.getByRole('combobox', { name: 'Filter projects' }), 'land')
    expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual(['web-landing', 'Open workspace…'])
    await user.keyboard('{Enter}')
    expect(onSelectWorkspace).toHaveBeenCalledWith('/work/web-landing')
  })

  it('reaches Open workspace… with the arrows', async () => {
    const user = userEvent.setup()
    const { onOpenFolder } = renderScreen()
    await user.click(screen.getByRole('button', { name: 'Project: openagentd. Change project' }))
    await screen.findByRole('listbox', { name: 'Projects' })

    await user.keyboard('{End}{Enter}')
    expect(onOpenFolder).toHaveBeenCalledTimes(1)
  })

  it('closes on Escape and gives focus back to the chip', async () => {
    const user = userEvent.setup()
    renderScreen()
    const chip = screen.getByRole('button', { name: 'Project: openagentd. Change project' })
    await user.click(chip)
    await screen.findByRole('listbox', { name: 'Projects' })

    await user.keyboard('{Escape}')
    expect(chip.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(chip)
    // The panel plays its exit before it unmounts.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})
