/**
 * Settings → Extensions (redesign 5.1, gallery page 6): skills, connectors
 * and plugins in one list with a filter by kind, the ask-in-chat hint, rows
 * that open today's editors, and Fix on a failed one, which starts a chat
 * with the error.
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const navigate = mock(() => Promise.resolve())
mock.module('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import type { ServerStatus } from '@/api/client'
import { ExtensionsSettingsPage } from '@/components/settings/pages/settings.extensions'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useUIStore } from '@/stores/useUIStore'

const server = (over: Partial<ServerStatus>): ServerStatus => ({
  name: 'github', transport: 'http', enabled: true, state: 'ready', error: null, tool_names: ['a', 'b'], started_at: null, config: null, ...over,
})

function renderPage(props: Partial<Parameters<typeof ExtensionsSettingsPage>[0]> = {}, seed?: (client: QueryClient) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } })
  client.setQueryData(queryKeys.health(), { status: 'ok', capabilities: ['api.plugins'] })
  client.setQueryData(queryKeys.mcp.list(), {
    servers: [
      server({ name: 'github', gallery: { id: 'github', name: 'GitHub', icon: null } }),
      server({ name: 'linear', state: 'error', error: 'OAuthTokenError: Token exchange failed (400): {"error":"invalid_grant"}', tool_names: [] }),
    ],
  })
  client.setQueryData(queryKeys.skillFiles.list(), {
    skills: [{ name: 'review', description: 'Review a diff', source: 'global-agents', built_in: false, editable: true, valid: true }],
  })
  client.setQueryData(queryKeys.plugins(), {
    dirs: [], plugins: [], unported: [],
    bundles: [{ name: 'media', version: null, description: 'Images and video', path: '/p', enabled: true, state: 'running', errors: [], warnings: [], skills: [], mcp_servers: [], tools: [{ name: 'media/img', description: '', read_only: true }], permissions: null, has_code: true }],
  })
  seed?.(client)
  const onOpen = mock(() => {})
  render(
    <QueryClientProvider client={client}>
      <ExtensionsSettingsPage onOpen={onOpen} {...props} />
    </QueryClientProvider>,
  )
  return { onOpen }
}

afterEach(() => {
  cleanup()
  useUIStore.setState({ composerPrefill: null })
  useAgentStore.setState({ _workspace: null })
})

describe('ExtensionsSettingsPage', () => {
  it('lists every kind in one list, says to add one by asking, and filters by kind', () => {
    renderPage()
    expect(screen.getByText(/To add one, ask in any chat/)).toBeInTheDocument()
    const filter = screen.getByRole('radiogroup', { name: 'Show' })
    expect(within(filter).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['All 4', 'Skills 1', 'Connectors 2', 'Plugins 1'])
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent)
    expect(rows).toEqual([
      expect.stringContaining('GitHubConnector · 2 tools · connected'),
      expect.stringContaining('linearConnector · sign-in failed. Fix asks the agent to sort it out.'),
      expect.stringContaining('reviewSkill · From ~/.agents'),
      expect.stringContaining('mediaPlugin · Images and video · 1 tool'),
    ])

    fireEvent.click(within(filter).getByRole('radio', { name: 'Skills 1' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
  })

  it("starts on one kind when opened as that kind's page", () => {
    renderPage({ kind: 'connectors' })
    expect(screen.getByRole('radio', { name: 'Connectors 2' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it("lists the open project's connectors too, from its .agents/mcp.json", () => {
    useAgentStore.setState({ _workspace: '/work/demo' })
    renderPage({}, (client) => client.setQueryData(queryKeys.mcp.workspaceList('/work/demo'), {
      servers: [server({ name: 'echo', state: 'needs_approval', tool_names: [], project: { workspace: '/work/demo', name: 'echo' } })],
    }))
    expect(screen.getByRole('button', { name: /^echo/ })).toHaveTextContent('Connector · waiting for your approval')
  })

  it("opens today's editor from a row", () => {
    const { onOpen } = renderPage()
    fireEvent.click(screen.getByRole('button', { name: /^GitHub/ }))
    expect(onOpen).toHaveBeenCalledWith('connectors-edit', 'github')
    fireEvent.click(screen.getByRole('button', { name: /^review/ }))
    expect(onOpen).toHaveBeenCalledWith('skills-edit', 'review')
    fireEvent.click(screen.getByRole('button', { name: /^media/ }))
    expect(onOpen).toHaveBeenCalledWith('plugins', undefined)
  })

  it('says what failed in one plain line, with the raw error behind Details', () => {
    renderPage()
    const row = screen.getByRole('button', { name: /^linear/ }).closest('li') as HTMLElement
    expect(within(row).queryByText(/invalid_grant/)).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Details of the error from linear' }))
    expect(within(row).getByText(/invalid_grant/)).toBeInTheDocument()
  })

  it('says a skill with a broken file is invalid in one line, its error behind Details', () => {
    renderPage({}, (client) => client.setQueryData(queryKeys.skillFiles.list(), {
      skills: [{ name: 'broken', description: '', source: 'global-agents', built_in: false, editable: true, valid: false, error: 'YAML parse error at line 3: mapping values are not allowed' }],
    }))
    const row = screen.getByRole('button', { name: /^broken/ }).closest('li') as HTMLElement
    expect(row).toHaveTextContent("Skill · its file can't be read. Fix asks the agent to sort it out.")
    expect(within(row).queryByText(/YAML parse error/)).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Details of the error from broken' }))
    expect(within(row).getByText(/YAML parse error/)).toBeInTheDocument()
  })

  it('has Fix only on a failed one, which starts a chat with the error and closes Settings', () => {
    useSettingsStore.setState({ open: true })
    renderPage()
    expect(screen.getAllByRole('button', { name: /^Fix/ })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Fix linear' }))
    expect(useSettingsStore.getState().open).toBe(false)
    expect(navigate).toHaveBeenCalled()
  })
})
