/**
 * Settings → Skills and Settings → Connectors: one list per page, the
 * ask-in-a-session hint, the ready-made connectors under the added ones,
 * rows that open their editors, and Fix on a failed one, which starts a
 * session with the error.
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

function renderPage(kind: 'skills' | 'connectors', seed?: (client: QueryClient) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } })
  client.setQueryData(queryKeys.mcp.list(), {
    servers: [
      server({ name: 'github', gallery: { id: 'github', name: 'GitHub', icon: null } }),
      server({ name: 'linear', state: 'error', error: 'OAuthTokenError: Token exchange failed (400): {"error":"invalid_grant"}', tool_names: [] }),
    ],
  })
  client.setQueryData(queryKeys.skillFiles.list(), {
    skills: [{ name: 'review', description: 'Review a diff', source: 'global-agents', built_in: false, editable: true, valid: true }],
  })
  client.setQueryData(queryKeys.mcp.gallery(), {
    source: 'cloud',
    entries: [{
      type: 'connector', id: 'sentry', name: 'Sentry', description: 'Errors and traces.', category: 'dev',
      url: 'https://mcp.sentry.dev/mcp', auth: 'oauth', server: null, update_for: null,
    }],
  })
  seed?.(client)
  const onOpen = mock(() => {})
  render(
    <QueryClientProvider client={client}>
      <ExtensionsSettingsPage kind={kind} onOpen={onOpen} />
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
  it('lists the added connectors, then the ready-made ones to add', () => {
    renderPage('connectors')
    expect(screen.getByRole('heading', { level: 1, name: 'Connectors' })).toBeInTheDocument()
    expect(screen.getByText(/Add a ready-made one below, or ask in any/)).toBeInTheDocument()
    const added = screen.getByRole('region', { name: 'Added 2' })
    expect(within(added).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringContaining('GitHub2 tools · connected'),
      expect.stringContaining('linearSign-in failed. Fix asks the agent to sort it out.'),
    ])
    const toAdd = screen.getByRole('region', { name: 'Add a connector 1' })
    expect(within(toAdd).getByRole('button', { name: /Add and sign in/ })).toBeInTheDocument()
  })

  it('shows only the ready-made list when none is added yet', () => {
    renderPage('connectors', (client) => client.setQueryData(queryKeys.mcp.list(), { servers: [] }))
    expect(screen.queryByRole('region', { name: /^Added/ })).toBeNull()
    expect(screen.queryByText('No connectors yet')).toBeNull()
    expect(screen.getByRole('region', { name: 'Add a connector 1' })).toBeInTheDocument()
  })

  it('lists only skills on the Skills page', () => {
    renderPage('skills')
    expect(screen.getByRole('heading', { level: 1, name: 'Skills' })).toBeInTheDocument()
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([expect.stringContaining('reviewFrom ~/.agents')])
  })

  it('says what each skill has turned off in its file, and mutes a disabled one', () => {
    const skill = (name: string, model_invocable: boolean, user_invocable: boolean) => ({
      name, description: 'd', source: 'global-agents', built_in: false, editable: true, valid: true, error: null, model_invocable, user_invocable,
    })
    renderPage('skills', (client) => client.setQueryData(queryKeys.skillFiles.list(), {
      skills: [skill('off', false, false), skill('mine', false, true), skill('theirs', true, false), skill('on', true, true)],
    }))
    const hint = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) }).textContent
    expect(hint('off')).toBe('offDisabled · From ~/.agents')
    expect(hint('mine')).toBe('mineOnly you run this · From ~/.agents')
    expect(hint('theirs')).toBe('theirsOnly agents load it · From ~/.agents')
    expect(hint('on')).toBe('onFrom ~/.agents')
    expect(screen.getByText('off')).toHaveClass('text-(--color-text-muted)')
    expect(screen.getByText('on')).not.toHaveClass('text-(--color-text-muted)')
  })

  it('says when a page has none yet', () => {
    renderPage('skills', (client) => client.setQueryData(queryKeys.skillFiles.list(), { skills: [] }))
    expect(screen.getByText('No skills yet')).toBeInTheDocument()
  })

  it("lists the open project's connectors too, from its .agents/mcp.json", () => {
    useAgentStore.setState({ _workspace: '/work/demo' })
    renderPage('connectors', (client) => client.setQueryData(queryKeys.mcp.workspaceList('/work/demo'), {
      servers: [server({ name: 'echo', state: 'needs_approval', tool_names: [], project: { workspace: '/work/demo', name: 'echo' } })],
    }))
    expect(screen.getByRole('button', { name: /^echo/ })).toHaveTextContent('Waiting for your approval')
  })

  // A row holds one control: on a phone it is the way to the connector's
  // page, which has its own On/Off; a desktop keeps the switch beside it.
  it('drops the on/off switch from a connector row on a phone, and keeps it on a desktop', async () => {
    const withConfig = (client: QueryClient) => client.setQueryData(queryKeys.mcp.list(), {
      servers: [server({ name: 'github', config: { transport: 'http', url: 'https://x.test', enabled: true } as unknown as ServerStatus['config'] })],
    })
    renderPage('connectors', withConfig)
    expect(screen.getByRole('switch', { name: /github/ })).toBeInTheDocument()
    cleanup()
    const { fakeMatchMedia } = await import('@/__tests__/helpers/comp-nz/module-stubs')
    const real = window.matchMedia
    window.matchMedia = fakeMatchMedia((query) => query.includes('pointer: coarse') || query.includes('max-width'))
    try {
      renderPage('connectors', withConfig)
      expect(screen.queryByRole('switch', { name: /github/ })).toBeNull()
      expect(screen.getByRole('button', { name: /^github/ })).toBeInTheDocument()
    } finally {
      window.matchMedia = real
    }
  })

  it("opens a connector's editor from its row", () => {
    const { onOpen } = renderPage('connectors')
    fireEvent.click(screen.getByRole('button', { name: /^GitHub/ }))
    expect(onOpen).toHaveBeenCalledWith('connectors-edit', 'github')
  })

  it("opens a skill's editor from its row", () => {
    const { onOpen } = renderPage('skills')
    fireEvent.click(screen.getByRole('button', { name: /^review/ }))
    expect(onOpen).toHaveBeenCalledWith('skills-edit', 'review')
  })

  it('says what failed in one plain line, with the raw error behind Details', () => {
    renderPage('connectors')
    const row = screen.getByRole('button', { name: /^linear/ }).closest('li') as HTMLElement
    expect(within(row).queryByText(/invalid_grant/)).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Details of the error from linear' }))
    expect(within(row).getByText(/invalid_grant/)).toBeInTheDocument()
  })

  it('says a skill with a broken file is invalid in one line, its error behind Details', () => {
    renderPage('skills', (client) => client.setQueryData(queryKeys.skillFiles.list(), {
      skills: [{ name: 'broken', description: '', source: 'global-agents', built_in: false, editable: true, valid: false, error: 'YAML parse error at line 3: mapping values are not allowed' }],
    }))
    const row = screen.getByRole('button', { name: /^broken/ }).closest('li') as HTMLElement
    expect(row).toHaveTextContent("Its file can't be read. Fix asks the agent to sort it out.")
    expect(within(row).queryByText(/YAML parse error/)).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Details of the error from broken' }))
    expect(within(row).getByText(/YAML parse error/)).toBeInTheDocument()
  })

  it('has Fix only on a failed one, which starts a session with the error and closes Settings', () => {
    useSettingsStore.setState({ open: true })
    renderPage('connectors')
    expect(screen.getAllByRole('button', { name: /^Fix/ })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Fix linear' }))
    expect(useSettingsStore.getState().open).toBe(false)
    expect(navigate).toHaveBeenCalled()
  })
})
