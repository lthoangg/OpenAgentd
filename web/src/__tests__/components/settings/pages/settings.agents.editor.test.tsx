/**
 * Settings → Agents → edit an agent: the fields a profile has, what blocks
 * Save, the body Save sends, a copy of a plugin's profile, and Delete.
 */
import '@testing-library/jest-dom'

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'

import type { AgentProfile, AgentProfileSaveBody } from '@/api/types'
import { AgentEditorPage } from '@/components/settings/pages/settings.agents.$name'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { useToastStore } from '@/stores/useToastStore'
import { profile } from '@/__tests__/helpers/agent-profiles/profiles'
import { renderWithQuery, testQueryClient } from '@/__tests__/helpers/settings/query'
import { useSettingsServer } from '@/__tests__/helpers/settings/server'

const server = useSettingsServer()

const WORKSPACE = '/repo/demo'
const PROFILES: AgentProfile[] = [
  profile('reviewer', { source: 'project', path: '/repo/demo/.agents/agents/reviewer.md', description: 'Reviews a diff.', disallowed_tools: ['team'], tools: ['read', 'shell'] }),
  profile('openagentd', { is_default: true }),
  profile('media', { source: 'plugin', plugin: 'media-generation', description: 'Makes media.', model: 'provider:model-large' }),
]

let saved: AgentProfileSaveBody[]
let deleted: string[]

/** `chat`: the session is in the Chat workspace, which has no project folder. */
function renderEditor(props: { mode: 'new' | 'edit'; selected: string | null }, { chat = false } = {}) {
  const client = testQueryClient({ staleTime: Number.POSITIVE_INFINITY })
  client.setQueryData(queryKeys.agentProfiles(chat ? null : WORKSPACE), { profiles: chat ? PROFILES.filter((p) => p.source !== 'project') : PROFILES })
  client.setQueryData(queryKeys.coding.tree(), { repositories: [], chat: chat ? { path: WORKSPACE, name: 'Chat' } : null })
  client.setQueryData(queryKeys.agentFiles.registry(), {
    tools: [{ name: 'read', description: 'Read files' }, { name: 'shell', description: 'Run commands' }, { name: 'patch', description: 'Edit files' }],
    skills: [],
    providers: ['provider'],
    models: [{ id: 'provider:model-large', provider: 'provider', model: 'model-large', vision: false, output_image: false, output_video: false, thinking_levels: ['low', 'high'], summary_trigger_tokens: 0, fast_mode: false }],
  })
  client.setQueryData(queryKeys.agentSettings(), { model: null, thinking_level: null })
  client.setQueryData(queryKeys.skillFiles.list(), { skills: [{ name: 'image-brief', description: 'Brief', source: 'global-agents', built_in: false, editable: true, valid: true }] })
  client.setQueryData(queryKeys.mcp.workspaceList(WORKSPACE), { servers: [] })
  useAgentStore.setState({ _workspace: WORKSPACE })
  const onBack = mock(() => {})
  const onSaved = mock((..._args: unknown[]) => {})
  renderWithQuery(<AgentEditorPage {...props} onBack={onBack} onSaved={onSaved} />, client)
  return { onBack, onSaved }
}

beforeEach(() => {
  saved = []
  deleted = []
  server.use(
    http.put('http://localhost/api/agent-profiles', async ({ request }) => {
      const body = (await request.json()) as AgentProfileSaveBody
      saved.push(body)
      return HttpResponse.json(profile(body.name, { source: body.scope }))
    }),
    http.delete('http://localhost/api/agent-profiles', ({ request }) => {
      deleted.push(new URL(request.url).search)
      return HttpResponse.json({ status: 'ok' })
    }),
  )
})

afterEach(() => {
  cleanup()
  useAgentStore.setState({ _workspace: null })
  useToastStore.setState({ toasts: [] })
})

const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' })

describe('editing a profile', () => {
  it('saves a new agent globally from the Chat workspace, which has no project folder', async () => {
    renderEditor({ mode: 'new', selected: null }, { chat: true })
    expect(screen.queryByRole('radiogroup', { name: 'Where' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'notes' } })
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Writes notes.' } })
    fireEvent.click(within(saveBar()!).getByRole('button', { name: /^Create agent/ }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0].scope).toBe('global')
    expect(saved[0].workspace).toBeUndefined()
  })

  it('names the page for the agent and the file Save writes, with its fields filled in', () => {
    renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    expect(screen.getByRole('heading', { level: 1, name: 'reviewer' })).toBeInTheDocument()
    expect(screen.getByText('.agents/agents/reviewer.md')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('reviewer')
    expect(screen.getByLabelText('Description')).toHaveValue('Reviews a diff.')
    expect(screen.getByRole('radio', { name: 'Choose…' })).toBeChecked()
    expect(screen.getByText('shell')).toBeInTheDocument()
    expect(saveBar()).toBeNull()
  })

  it('lets a profile that sets no model use the default one', () => {
    renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    expect(screen.getByLabelText('Model')).toHaveAttribute('placeholder', 'Default model')
  })

  it('shows the two ways to start it as switches that are on', () => {
    renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    expect(screen.getByRole('switch', { name: 'You, from New session' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Other agents, with team' })).toBeChecked()
  })

  it('saves what changed in one request that keeps the tools it could not show', async () => {
    const { onSaved } = renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Reviews a diff for bugs.' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Other agents, with team' }))
    fireEvent.click(within(saveBar()!).getByRole('button', { name: /^Save/ }))

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({
      scope: 'project', workspace: WORKSPACE, name: 'reviewer', description: 'Reviews a diff for bugs.',
      tools: ['read', 'shell'], disallowed_tools: ['team'], user_invocable: true, model_invocable: false, model: null,
    })
    expect(saved[0].previous_name).toBe('reviewer')
    // The name is unchanged, so Settings stays on this profile.
    await waitFor(() => expect(saveBar()).toBeNull())
    expect(onSaved).toHaveBeenCalledWith('project:reviewer')
  })

  it('asks the server to drop the old file when the name changes, and moves on to the new name', async () => {
    const { onSaved } = renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'code-reviewer' } })
    fireEvent.click(within(saveBar()!).getByRole('button', { name: /^Save/ }))

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({ name: 'code-reviewer', previous_name: 'reviewer' })
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('project:code-reviewer'))
  })

  it('removes the old file itself when the agent moves to the global folder', async () => {
    renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    fireEvent.click(screen.getByRole('radio', { name: 'Global' }))
    expect(screen.getByText('~/.config/openagentd/agents/reviewer.md')).toBeInTheDocument()
    fireEvent.click(within(saveBar()!).getByRole('button', { name: /^Save/ }))

    await waitFor(() => expect(deleted).toHaveLength(1))
    expect(saved[0]).toMatchObject({ scope: 'global', name: 'reviewer' })
    expect(saved[0].workspace).toBeUndefined()
    expect(deleted[0]).toBe(`?scope=project&workspace=${encodeURIComponent(WORKSPACE)}&name=reviewer`)
  })

  it('says why Save is blocked and does not send an invalid name', () => {
    renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Code Reviewer' } })
    expect(screen.getAllByText('Use lowercase letters, digits and dashes.').length).toBeGreaterThan(0)
    expect(within(saveBar()!).getByRole('button', { name: /^Save/ })).toBeDisabled()
  })

  it('blocks Save on a chosen tool list with nothing in it', () => {
    renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    fireEvent.click(screen.getByRole('button', { name: 'Remove read' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove shell' }))
    expect(screen.getAllByText('Add a tool, or choose All tools.').length).toBeGreaterThan(0)
    expect(within(saveBar()!).getByRole('button', { name: /^Save/ })).toBeDisabled()
  })

  it('saves every tool as none listed once All tools is chosen', async () => {
    renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    fireEvent.click(screen.getByRole('radio', { name: 'All tools' }))
    fireEvent.click(within(saveBar()!).getByRole('button', { name: /^Save/ }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0].tools).toBeNull()
  })

  it('asks before leaving with unsaved edits', () => {
    const { onBack } = renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to Agents' }))
    expect(onBack).not.toHaveBeenCalled()
    expect(screen.getByText('Discard changes?')).toBeInTheDocument()
  })

  it('deletes after a confirmation that names the file', async () => {
    const { onBack } = renderEditor({ mode: 'edit', selected: 'project:reviewer' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
    expect(screen.getByText(/\.agents\/agents\/reviewer\.md is removed/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete agent' }))
    await waitFor(() => expect(onBack).toHaveBeenCalled())
    expect(deleted).toEqual([`?scope=project&workspace=${encodeURIComponent(WORKSPACE)}&name=reviewer`])
  })

  it('says the agent is gone when the profile is no longer listed', () => {
    renderEditor({ mode: 'edit', selected: 'project:vanished' })
    expect(screen.getByText(/This agent is gone/)).toBeInTheDocument()
  })
})

describe('a new agent', () => {
  it('starts blank in this project, with no save bar and no Delete', () => {
    renderEditor({ mode: 'new', selected: null })
    expect(screen.getByRole('heading', { level: 1, name: 'New agent' })).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('')
    expect(screen.getByRole('radio', { name: 'This workspace (demo)' })).toBeChecked()
    expect(screen.getByText('.agents/agents/<name>.md')).toBeInTheDocument()
    expect(saveBar()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull()
  })

  it('needs a name and a description before it can be created', () => {
    renderEditor({ mode: 'new', selected: null })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Be brief.' } })
    const bar = saveBar()!
    expect(within(bar).getByText('Give it a name.')).toBeInTheDocument()
    expect(within(bar).getByRole('button', { name: 'Create agent' })).toBeDisabled()
  })

  it('refuses a name already used in the same place', () => {
    renderEditor({ mode: 'new', selected: null })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'reviewer' } })
    expect(screen.getAllByText('A project agent named reviewer already exists.').length).toBeGreaterThan(0)
  })

  it('creates it and moves on to its own page', async () => {
    const { onSaved } = renderEditor({ mode: 'new', selected: null })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'docs' } })
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Writes docs.' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Keep it short.' } })
    fireEvent.click(within(saveBar()!).getByRole('button', { name: 'Create agent' }))

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({
      scope: 'project', workspace: WORKSPACE, name: 'docs', description: 'Writes docs.', instructions: 'Keep it short.',
      tools: null, connectors: null, skills: [], model: null, user_invocable: true, model_invocable: true,
    })
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('project:docs'))
  })

  it('copies a plugin\'s profile and can be saved as it is', async () => {
    const { onSaved } = renderEditor({ mode: 'new', selected: 'media' })
    expect(screen.getByLabelText('Name')).toHaveValue('media')
    expect(screen.getByLabelText('Description')).toHaveValue('Makes media.')
    expect(screen.getByRole('radio', { name: 'This workspace (demo)' })).toBeChecked()
    fireEvent.click(within(saveBar()!).getByRole('button', { name: 'Create agent' }))

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({ scope: 'project', name: 'media', model: 'provider:model-large' })
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('project:media'))
  })
})
