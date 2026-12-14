import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { renderWithQuery } from '@/__tests__/helpers/comp-nz/render'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { CodingWorkspaceTreeResponse, SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { useAgentStore } from '@/stores/useAgentStore'
import { profile } from '@/__tests__/helpers/agent-profiles/profiles'
import type { AgentProfile } from '@/api/types'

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
    { path: '/work/notes', name: 'notes', worktrees: [], git: false },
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
  setup = null,
  computers,
  profiles,
}: {
  workspace?: string
  isChat?: boolean
  isMobile?: boolean
  leaving?: boolean
  composerPlaceholderHeight?: number
  here?: SessionResponse[]
  everywhere?: SessionResponse[]
  phone?: boolean
  setup?: ReactNode
  /** Saved servers the app knows, as the shell reports them: with several, the screen names the computer. */
  computers?: { base_url: string; name: string }[]
  /** The agent profiles the server lists for the workspace; none loaded when absent. */
  profiles?: AgentProfile[]
  /** Whether any session exists (the starters); ``undefined``: not known yet. */
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.coding.tree(), tree)
  if (computers) {
    client.setQueryData(queryKeys.backendStatus(), {
      base_url: computers[0].base_url, mode: 'external', sidecar_running: false, external: true, supports_bundled: false, servers: computers,
    })
  }
  if (profiles) client.setQueryData(queryKeys.agentProfiles(workspace), { profiles })
  // A repository with a branch: the screen must still not show it, nor ask for it.
  client.setQueryData(queryKeys.coding.status(workspace), { is_git_repo: true, branch: 'main' })
  client.setQueryData(queryKeys.session.sessions.workspace(workspace, 'activity'), page(here))
  client.setQueryData(queryKeys.session.sessions.everywhere('activity'), page(everywhere))
  const onSelectWorkspace = mock((..._args: unknown[]) => {})
  const onOpenFolder = mock(() => {})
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
        setup={setup}
        leaving={leaving}
        composerPlaceholderHeight={composerPlaceholderHeight}
        onSelectWorkspace={onSelectWorkspace}
        onOpenFolder={onOpenFolder}
      />
    </QueryClientProvider>,
  )
  return { onSelectWorkspace, onOpenFolder }
}

beforeEach(() => {
  useDisplayPrefsStore.setState({ keyHintViews: 0 })
  globalThis.fetch = mock(() => new Promise<Response>(() => {})) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  useAgentStore.setState({ sessionAgentProfile: null })
  navigate.mockClear()
  globalThis.fetch = realFetch
})

describe('NewSessionScreen', () => {
  it('names the keys for search, commands, files and shortcuts under the composer on desktop', () => {
    renderScreen()
    expect(screen.getByText('all shortcuts')).toBeTruthy()
  })

  it('names no keys on a phone or while the screen is handing off to the chat', () => {
    renderScreen({ isMobile: true, phone: true })
    cleanup()
    renderScreen({ leaving: true })
    expect(screen.queryByText('all shortcuts')).toBeNull()
  })

  it('is just the composer under the workspace chip: no heading, no Continue', () => {
    renderScreen({ here: [session('s1', 'Earlier work', REPO)], everywhere: [session('s1', 'Earlier work', REPO)] })
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(screen.queryByText('Continue')).toBeNull()
    expect(screen.queryByText('Earlier work')).toBeNull()
    expect(within(screen.getByRole('button', { name: 'Repo: openagentd. Change workspace' })).getByText('Repo:')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Composer' })).toBeTruthy()
    expect(screen.queryByText('main')).toBeNull()
  })

  it('on a phone: the workspace above, the composer docked below', () => {
    renderScreen({ isMobile: true, phone: true })
    expect(screen.getByRole('button', { name: 'Repo: openagentd. Change workspace' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Composer' })).toBeNull()
  })

  it('calls a git repository a Repo, a folder without git a Folder, and leaves Chat as it is', () => {
    renderScreen({ workspace: '/work/web-landing' })
    expect(within(screen.getByRole('button', { name: 'Repo: web-landing. Change workspace' })).getByText('Repo:')).toBeTruthy()
    cleanup()
    renderScreen({ workspace: '/work/notes' })
    expect(within(screen.getByRole('button', { name: 'Folder: notes. Change workspace' })).getByText('Folder:')).toBeTruthy()
    cleanup()
    renderScreen({ workspace: CHAT.path, isChat: true })
    expect(screen.getByRole('button', { name: 'Workspace: Chat. Change workspace' }).textContent).toBe('Chat')
    cleanup()
    // A worktree is a checkout of its repository.
    renderScreen({ workspace: '/wt/sidebar' })
    expect(screen.getByRole('button', { name: 'Repo: sidebar. Change workspace' })).toBeTruthy()
  })

  it('names the computer only while the app knows more than one', () => {
    renderScreen()
    expect(screen.queryByText(/^on /)).toBeNull()
    cleanup()
    renderScreen({ computers: [{ base_url: 'http://192.168.1.20:4082', name: 'Studio Mac' }, { base_url: 'http://192.168.1.30:4082', name: 'Lab' }] })
    expect(screen.getByText('on Studio Mac').tagName).not.toBe('BUTTON')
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
    // Let any query the mount starts send its request.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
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
    renderWithQuery(<NewSessionScreen workspace={REPO} workspaceName="openagentd" isChat={false} chatWorkspace={CHAT} isMobile={false} onSelectWorkspace={() => {}} onOpenFolder={() => {}} />)

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load folders.")
    // The picker still opens, so Open workspace… stays in reach.
    expect(screen.getByRole('button', { name: 'Workspace: openagentd. Change workspace' })).toBeTruthy()
    fail = false
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('offers no starter prompts, on desktop or a phone', () => {
    renderScreen()
    expect(screen.queryByRole('list', { name: 'Starters' })).toBeNull()
    cleanup()
    renderScreen({ isMobile: true, phone: true })
    expect(screen.queryByRole('list', { name: 'Starters' })).toBeNull()
  })

  it('hosts the composer when centered, with no hint line under it', () => {
    renderScreen()
    expect(screen.getByRole('textbox', { name: 'Composer' })).toBeTruthy()
    expect(screen.queryByLabelText('Shortcuts')).toBeNull()
    expect(screen.queryByText(/for commands/)).toBeNull()
    expect(screen.queryByText(/Start typing/)).toBeNull()
  })

  it('gives the setup card the composer\'s width on desktop, so their edges line up', () => {
    renderScreen({ setup: <section aria-label="Setup card" /> })
    // The composer's own wrapper (components/composer/Composer.tsx) is max-w-160.
    expect(screen.getByRole('region', { name: 'Setup card' }).parentElement!.className).toContain('max-w-160')
  })

  it('lets the setup card fill the width on a phone', () => {
    renderScreen({ phone: true, isMobile: true, setup: <section aria-label="Setup card" /> })
    expect(screen.getByRole('region', { name: 'Setup card' }).parentElement!.className).not.toContain('max-w-160')
  })

  it('fades out as an inert copy that holds the composer’s place while leaving', () => {
    renderScreen({ leaving: true, composerPlaceholderHeight: 96 })
    const leaving = screen.getByTestId('new-session-screen-leaving')
    expect(leaving.getAttribute('aria-hidden')).toBe('true')
    expect(leaving.hasAttribute('inert')).toBe(true)
    expect(screen.queryByTestId('new-session-screen')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Composer' })).toBeNull()
    const placeholder = leaving.querySelector('[data-composer-placeholder]') as HTMLElement | null
    expect(placeholder?.style.height).toBe('96px')
  })
})


describe('WorkspacePicker', () => {
  it('filters folders and picks one with the keyboard', async () => {
    const user = userEvent.setup()
    const { onSelectWorkspace } = renderScreen()
    await user.click(screen.getByRole('button', { name: 'Repo: openagentd. Change workspace' }))

    const listbox = await screen.findByRole('listbox', { name: 'Workspaces' })
    expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Chat',
      'openagentd',
      'wt-sidebar',
      'web-landing',
      'agent-sdk',
      'notes',
      'Open workspace…',
    ])
    expect(within(listbox).getByRole('option', { name: 'openagentd' }).getAttribute('aria-selected')).toBe('true')

    await user.type(screen.getByRole('combobox', { name: 'Filter workspaces' }), 'land')
    expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual(['web-landing', 'Open workspace…'])
    await user.keyboard('{Enter}')
    expect(onSelectWorkspace).toHaveBeenCalledWith('/work/web-landing')
  })

  it('reaches Open workspace… with the arrows', async () => {
    const user = userEvent.setup()
    const { onOpenFolder } = renderScreen()
    await user.click(screen.getByRole('button', { name: 'Repo: openagentd. Change workspace' }))
    await screen.findByRole('listbox', { name: 'Workspaces' })

    await user.keyboard('{End}{Enter}')
    expect(onOpenFolder).toHaveBeenCalledTimes(1)
  })

  it('closes on Escape and gives focus back to the chip', async () => {
    const user = userEvent.setup()
    renderScreen()
    const chip = screen.getByRole('button', { name: 'Repo: openagentd. Change workspace' })
    await user.click(chip)
    await screen.findByRole('listbox', { name: 'Workspaces' })

    await user.keyboard('{Escape}')
    expect(chip.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(chip)
    // The panel plays its exit before it unmounts.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    expect(screen.queryByRole('listbox')).toBeNull()
  })
})

describe('NewSessionScreen agent chip', () => {
  const several = [
    profile('openagentd', { is_default: true, description: 'Runs when you pick no other agent.' }),
    profile('reviewer', { description: 'Reviews a diff.' }),
    profile('docs', { description: 'Writes docs.', user_invocable: false }),
  ]

  it('is not shown while there is only the default agent to start', () => {
    renderScreen({ profiles: [several[0], several[2]] })
    expect(screen.queryByRole('button', { name: /^Agent:/ })).toBeNull()
  })

  it('is not shown before the profiles are known', () => {
    renderScreen()
    expect(screen.queryByRole('button', { name: /^Agent:/ })).toBeNull()
  })

  it('sits beside the workspace chip, names the default agent, and leaves out one you cannot start', async () => {
    renderScreen({ profiles: several })
    const user = userEvent.setup()
    expect(screen.getByRole('button', { name: 'Repo: openagentd. Change workspace' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Agent: openagentd. Change agent' }))
    expect(within(screen.getByRole('listbox', { name: 'Agent' })).getAllByRole('option').map((o) => o.textContent?.split(/(?=[A-Z])/)[0])).toEqual(['openagentd', 'reviewer'])
  })

  it('keeps the pick for the first message, and none when the default is picked again', async () => {
    renderScreen({ profiles: several })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Agent: openagentd. Change agent' }))
    await user.click(screen.getByRole('option', { name: /reviewer/ }))
    expect(useAgentStore.getState().sessionAgentProfile).toBe('reviewer')
    expect(screen.getByRole('button', { name: 'Agent: reviewer. Change agent' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Agent: reviewer. Change agent' }))
    await user.click(screen.getByRole('option', { name: /openagentd/ }))
    expect(useAgentStore.getState().sessionAgentProfile).toBeNull()
  })

  it('drops a pick this workspace no longer lists', () => {
    useAgentStore.setState({ sessionAgentProfile: 'gone' })
    renderScreen({ profiles: several })
    expect(useAgentStore.getState().sessionAgentProfile).toBeNull()
    expect(screen.getByRole('button', { name: 'Agent: openagentd. Change agent' })).toBeTruthy()
  })

  it('opens as a sheet on a phone', async () => {
    renderScreen({ profiles: several, isMobile: true, phone: true })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Agent: openagentd. Change agent' }))
    expect(screen.getByRole('dialog', { name: 'Agent' })).toBeTruthy()
  })
})
