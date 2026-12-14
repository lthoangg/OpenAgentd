/**
 * Settings → Agents: the profiles a workspace can run as, grouped by where
 * their file lives, with what each one allows, its model and its warnings.
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { AgentsSettingsPage } from '@/components/settings/pages/settings.agents'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { profile } from '@/__tests__/helpers/agent-profiles/profiles'
import type { AgentProfile } from '@/api/types'

const PROFILES: AgentProfile[] = [
  profile('reviewer', { source: 'project', path: '/repo/demo/.agents/agents/reviewer.md', model: 'provider:model-large', overrides: 'global' }),
  profile('docs', { source: 'project', path: '/repo/demo/.agents/agents/docs.md', user_invocable: false }),
  profile('openagentd', { is_default: true, instructions: '' }),
  profile('reviewer', { description: 'Reviews code for bugs.', model_invocable: true }),
  profile('researcher', { model_invocable: false, warnings: ['tools: Glob not available, ignored'] }),
  profile('media', { source: 'plugin', plugin: 'media-generation', path: '/plugins/media-generation/agents/media.md' }),
]

function renderPage(profiles: AgentProfile[] = PROFILES, workspace: string | null = '/repo/demo') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } })
  client.setQueryData(queryKeys.agentProfiles(workspace), { profiles })
  useAgentStore.setState({ _workspace: workspace })
  const onOpen = mock(() => {})
  render(
    <QueryClientProvider client={client}>
      <AgentsSettingsPage onOpen={onOpen} />
    </QueryClientProvider>,
  )
  return { onOpen }
}

afterEach(() => {
  cleanup()
  useAgentStore.setState({ _workspace: null })
})

describe('AgentsSettingsPage', () => {
  it('groups profiles by where their file lives, with each group\'s size', () => {
    renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'This workspace (demo) 2' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Global 3' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'From plugins (media-generation) 1' })).toBeInTheDocument()
  })

  it('shows what each profile allows, its model and what it overrides', () => {
    renderPage()
    const project = screen.getByRole('region', { name: 'This workspace (demo) 2' })
    const reviewer = within(project).getByRole('button', { name: /reviewer/ })
    expect(within(reviewer).getByText('You can start')).toBeInTheDocument()
    expect(within(reviewer).getByText('Agents can start')).toBeInTheDocument()
    expect(within(reviewer).getByText('Overrides global')).toBeInTheDocument()
    expect(within(reviewer).getByText('provider:model-large')).toBeInTheDocument()
    const docs = within(project).getByRole('button', { name: /docs/ })
    expect(within(docs).queryByText('You can start')).toBeNull()
    expect(within(docs).getByText('Default model')).toBeInTheDocument()
  })

  it('marks the default profile and hints at its empty instructions', () => {
    renderPage()
    const row = within(screen.getByRole('region', { name: 'Global 3' })).getByRole('button', { name: /openagentd/ })
    expect(within(row).getByText('Default')).toBeInTheDocument()
    expect(within(row).getByText(/No instructions yet/)).toBeInTheDocument()
  })

  it('says nothing about instructions on a profile that has them', () => {
    renderPage()
    const row = within(screen.getByRole('region', { name: 'Global 3' })).getByRole('button', { name: /researcher/ })
    expect(within(row).queryByText(/No instructions yet/)).toBeNull()
  })

  it('shows each warning on its profile', () => {
    renderPage()
    const row = within(screen.getByRole('region', { name: 'Global 3' })).getByRole('button', { name: /researcher/ })
    expect(within(row).getByText('tools: Glob not available, ignored')).toBeInTheDocument()
  })

  it('opens a profile by its place and name, so a project one and a global one apart', () => {
    const { onOpen } = renderPage()
    fireEvent.click(within(screen.getByRole('region', { name: 'Global 3' })).getByRole('button', { name: /reviewer/ }))
    expect(onOpen).toHaveBeenLastCalledWith('agents-edit', 'global:reviewer')
    fireEvent.click(within(screen.getByRole('region', { name: 'This workspace (demo) 2' })).getByRole('button', { name: /reviewer/ }))
    expect(onOpen).toHaveBeenLastCalledWith('agents-edit', 'project:reviewer')
  })

  it('leaves a plugin profile read-only, with Copy to edit', () => {
    const { onOpen } = renderPage()
    const plugin = screen.getByRole('region', { name: 'From plugins (media-generation) 1' })
    expect(within(plugin).queryByRole('button', { name: /^media/ })).toBeNull()
    fireEvent.click(within(plugin).getByRole('button', { name: 'Copy to edit media' }))
    expect(onOpen).toHaveBeenLastCalledWith('agents-new', 'media')
  })

  it('starts a new agent from the header', () => {
    const { onOpen } = renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'New agent' }))
    expect(onOpen).toHaveBeenLastCalledWith('agents-new', undefined)
  })

  it('has no project group without a workspace', () => {
    renderPage(PROFILES.filter((p) => p.source !== 'project'), null)
    expect(screen.queryByRole('region', { name: /^This workspace/ })).toBeNull()
    expect(screen.getByRole('region', { name: 'Global 3' })).toBeInTheDocument()
  })
})
