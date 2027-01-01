/**
 * Settings → Agents: the profile files listed and edited as text. A save
 * carries the etag it read, a changed file asks to reload, a plugin's file is
 * read-only, and a file that does not load is listed with why.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { ApiValidationError, type AgentFileRef, type AgentFileText, type AgentProfilesResponse } from '@/api/client'
import { AgentsSettingsPage } from '@/components/settings/pages/settings.agents'
import { useAgentStore } from '@/stores/useAgentStore'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))
mock.module('@/queries/useChatWorkspace', () => ({ useChatWorkspace: () => ({ path: '/home/me', name: 'Chat' }) }))

const LIST: AgentProfilesResponse = {
  profiles: [
    { name: 'openagentd', description: 'The default.', place: 'global', plugin: null, file: 'openagentd.md', path: '~/.config/openagentd/agents/openagentd.md', model: 'openai:gpt-5', thinking_level: 'high', is_default: true, user_invocable: true, model_invocable: true, warnings: [], in_use: true },
    { name: 'reviewer', description: 'Reviews.', place: 'global', plugin: null, file: 'reviewer.md', path: '~/.config/openagentd/agents/reviewer.md', model: 'openai:gpt-5', thinking_level: null, is_default: false, user_invocable: false, model_invocable: true, warnings: ['`tools` is ignored: every agent has every tool, skill, plugin and connector.'], in_use: true },
    { name: 'media', description: 'Media.', place: 'plugin', plugin: 'kit', file: 'media.md', path: '~/plugins/kit/agents/media.md', model: 'openai:gpt-5', thinking_level: null, is_default: false, user_invocable: true, model_invocable: true, warnings: [], in_use: true },
  ],
  skipped: [{ place: 'global', plugin: null, file: 'draft.md', path: '~/.config/openagentd/agents/draft.md', reason: 'no model: every agent names its own' }],
}

const FILES: Record<string, AgentFileText> = {
  'openagentd.md': { file: 'openagentd.md', path: LIST.profiles[0].path, content: '---\nname: openagentd\nmodel: openai:gpt-5\n---\nBe brief.\n', etag: '"e1"', read_only: false },
  'reviewer.md': { file: 'reviewer.md', path: LIST.profiles[1].path, content: '---\nname: reviewer\ntools: [read]\n---\nReview.\n', etag: '"e2"', read_only: false },
  'media.md': { file: 'media.md', path: LIST.profiles[2].path, content: '---\nname: media\n---\nCut.\n', etag: '"e3"', read_only: true },
  'draft.md': { file: 'draft.md', path: LIST.skipped[0].path, content: '---\nname: draft\n---\n', etag: '"e4"', read_only: false },
}

const saved = async () => FILES['openagentd.md']
const mockSave = mock(saved)
const mockCreate = mock(async (vars: unknown) => ({ ...FILES['draft.md'], file: `${(vars as { name: string }).name}.md` }))
const mockDelete = mock(async () => undefined)

mock.module('@/queries', () => ({
  useAgentProfilesQuery: () => ({ data: LIST, isLoading: false, isError: false, isFetching: false, refetch: mock(async () => ({})) }),
  useAgentFileQuery: (ref: AgentFileRef | null) => ({
    data: ref ? FILES[ref.file] : undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null,
    refetch: mock(async () => ({ data: ref ? FILES[ref.file] : undefined })),
  }),
  useSaveAgentFileMutation: () => ({ mutateAsync: mockSave, isPending: false }),
  useCreateAgentFileMutation: () => ({ mutateAsync: mockCreate, isPending: false }),
  useDeleteAgentFileMutation: () => ({ mutateAsync: mockDelete, isPending: false }),
}))

const editor = (file: string) => screen.getByLabelText(`Edit ${file}`) as HTMLTextAreaElement
const openRow = (text: string) => fireEvent.click(screen.getByText(text, { selector: 'button span' }).closest('button')!)

describe('AgentsSettingsPage', () => {
  afterEach(() => {
    cleanup()
    mockSave.mockClear()
    mockSave.mockImplementation(saved)
    mockCreate.mockClear()
    mockDelete.mockClear()
    useAgentStore.setState({ _workspace: null })
  })

  it('lists every profile with where it is from, and the files that do not load', () => {
    render(<AgentsSettingsPage />)
    expect(screen.getByText('Agents', { selector: 'span' }).textContent).toBe('Agents 3')
    expect(screen.getByText('Default')).toBeDefined()
    expect(screen.getByText('openai:gpt-5, high')).toBeDefined()
    expect(screen.getByText('Plugin kit')).toBeDefined()
    expect(screen.getByText('1 note')).toBeDefined()
    expect(screen.getByText('Not loaded')).toBeDefined()
    expect(screen.getByText('no model: every agent names its own')).toBeDefined()
  })

  it('opens the default agent first and saves its text with the etag it read', () => {
    render(<AgentsSettingsPage />)
    expect(editor('openagentd.md').value).toContain('Be brief.')
    fireEvent.change(editor('openagentd.md'), { target: { value: '---\nname: openagentd\nmodel: openai:gpt-5\n---\nBe briefer.\n' } })
    fireEvent.click(screen.getByText('Save'))
    expect(mockSave).toHaveBeenCalledTimes(1)
    const args = mockSave.mock.calls[0][0] as unknown as { ref: AgentFileRef; content: string; ifMatch: string }
    expect([args.ref.place, args.ref.file, args.ifMatch]).toEqual(['global', 'openagentd.md', '"e1"'])
    expect(args.content).toContain('Be briefer.')
  })

  it('asks to reload when the file changed since it was opened', async () => {
    mockSave.mockImplementation(async () => { throw new ApiValidationError(412, 'changed') })
    render(<AgentsSettingsPage />)
    fireEvent.change(editor('openagentd.md'), { target: { value: 'edited' } })
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(screen.getByText('This file changed elsewhere')).toBeDefined())
    expect(screen.getByText('Keep my draft')).toBeDefined()
  })

  it("names what a profile's file says that this app ignores, and what user-invocable does", () => {
    render(<AgentsSettingsPage />)
    openRow('reviewer')
    expect(editor('reviewer.md').value).toContain('tools: [read]')
    const notes = [...document.querySelectorAll('[role="status"] li')].map((li) => li.textContent)
    expect(notes).toEqual([
      'tools is ignored: every agent has every tool, skill, plugin and connector.',
      'user-invocable is off, so this agent starts no other agent.',
    ])
  })

  it("opens a plugin's file read-only, with nothing to delete", () => {
    render(<AgentsSettingsPage />)
    openRow('media')
    expect(editor('media.md').readOnly).toBe(true)
    expect(screen.getByText('Read-only')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'More actions for media.md' }))
    expect(screen.queryByText('Delete agent…')).toBeNull()
  })

  it('opens a file that does not load, with why', () => {
    render(<AgentsSettingsPage />)
    openRow('draft.md')
    expect(editor('draft.md').value).toContain('name: draft')
    expect(screen.getByText('This file does not load')).toBeDefined()
  })

  it('deletes the file Delete agent… asked about, with the etag it was read with', async () => {
    render(<AgentsSettingsPage />)
    openRow('reviewer')
    fireEvent.click(screen.getByRole('button', { name: 'More actions for reviewer.md' }))
    fireEvent.click(screen.getByText('Delete agent…'))
    expect(within(screen.getByRole('dialog')).getByText('~/.config/openagentd/agents/reviewer.md')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Delete agent' }))
    await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(1))
    const args = mockDelete.mock.calls[0] as unknown as [{ ref: AgentFileRef; ifMatch: string }]
    expect([args[0].ref.file, args[0].ifMatch]).toEqual(['reviewer.md', '"e2"'])
  })

  it('starts a new agent from its name, in this workspace when one is open', async () => {
    useAgentStore.setState({ _workspace: '/work/app' })
    render(<AgentsSettingsPage />)
    fireEvent.click(screen.getByText('New agent'))
    fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'media-editor' } })
    fireEvent.click(screen.getByRole('radio', { name: 'This workspace' }))
    fireEvent.click(screen.getByText('Create'))
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1))
    expect(mockCreate.mock.calls[0][0]).toEqual({ name: 'media-editor', place: 'project', workspace: '/work/app' })
  })

  it('offers no workspace place in Chat', () => {
    useAgentStore.setState({ _workspace: '/home/me' })
    render(<AgentsSettingsPage />)
    fireEvent.click(screen.getByText('New agent'))
    expect(screen.queryByText('This workspace')).toBeNull()
  })

  // On a phone the list reads like every other Settings list: a titled card
  // of rows that ends with its last row, New agent beside the title.
  it('on a phone, lists the agents as rows in a card that fits them', async () => {
    const { fakeMatchMedia } = await import('@/__tests__/helpers/comp-nz/module-stubs')
    const real = window.matchMedia
    window.matchMedia = fakeMatchMedia((query) => query.includes('pointer: coarse') || query.includes('max-width'))
    try {
      render(<AgentsSettingsPage />)
      expect(document.querySelector('[data-agents-pane]')).toBeNull()
      const section = screen.getByRole('heading', { name: 'Agent files' }).closest('section')!
      expect(within(section).getByRole('button', { name: 'New agent' })).toBeDefined()
      const row = within(section).getByText('reviewer', { selector: 'button span' }).closest('button')!
      expect(row.className).toContain('min-h-(--phone-row)')
    } finally {
      window.matchMedia = real
    }
  })
})
