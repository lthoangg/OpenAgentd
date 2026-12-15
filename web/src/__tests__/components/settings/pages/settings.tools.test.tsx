/**
 * Settings → Tools: the Code checks switch (language servers), then every
 * built-in tool, grouped, with nothing to change: they are all always on.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const TOOLS = [
  {
    name: 'read',
    description: 'Read a file or list a folder.',
    details: 'Text comes back verbatim. Use `offset` and `limit` for more.',
  },
  { name: 'shell', description: 'Run a command.' },
  { name: 'team', description: 'Start copies of the agent that work in the background.' },
  { name: 'web', description: 'Search the public web, or fetch a page.' },
  { name: 'brand_new', description: 'A tool this page does not know yet.' },
]
let registry: Record<string, unknown> = {}
mock.module('@/queries', () => ({ useRegistryQuery: () => registry }))

const LANGUAGES = [
  { id: 'python', name: 'Python', extensions: ['.py'], servers: [{ name: 'ty', source: 'bundled', install: null }, { name: 'ruff', source: 'bundled', install: null }], running: 2 },
  { id: 'typescript', name: 'TypeScript, JavaScript', extensions: ['.ts', '.tsx', '.js', '.jsx'], servers: [{ name: 'typescript-language-server', source: 'managed', install: null }], running: 0 },
  { id: 'go', name: 'Go', extensions: ['.go'], servers: [{ name: 'gopls', source: 'path', install: null }], running: 0 },
  { id: 'c', name: 'C, C++', extensions: ['.c', '.cpp', '.h', '.hpp'], servers: [{ name: 'clangd', source: 'missing', install: 'xcode-select --install' }], running: 0 },
]
let lsp: { data?: { enabled?: boolean; downloads_enabled?: boolean; languages?: unknown[] } } = { data: { enabled: true } }
let saveFails = false
const saved: unknown[] = []
const pushed: unknown[] = []
mock.module('@/queries/useLspSettingsQuery', () => ({
  useLspSettingsQuery: () => lsp,
  useUpdateLspSettingsMutation: () => ({
    isPending: false,
    mutate: (body: { enabled: boolean }, opts: { onError: (e: Error) => void }) => {
      saved.push(body)
      if (saveFails) opts.onError(new Error('PUT /settings/lsp: 500'))
      else lsp = { data: { ...lsp.data, enabled: body.enabled } }
    },
  }),
}))
mock.module('@/stores/useToastStore', () => ({ useToastStore: { getState: () => ({ push: (t: unknown) => pushed.push(t) }) } }))

const { ToolsSettingsPage, groupTools } = await import('@/components/settings/pages/settings.tools')

afterEach(() => {
  cleanup()
  lsp = { data: { enabled: true } }
  saveFails = false
  saved.length = 0
  pushed.length = 0
})

const LOADED = { data: { tools: TOOLS, skills: [], providers: [], models: [] }, isLoading: false, isError: false, isPlaceholderData: false }

describe('ToolsSettingsPage', () => {
  it('lists every tool under its group, with no switch or Save of its own', () => {
    registry = LOADED
    render(<ToolsSettingsPage />)
    for (const t of TOOLS) expect(screen.getByText(t.name)).toBeTruthy()
    for (const heading of ['Files', 'Commands and web', 'Planning and teamwork', 'Other']) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
    }
    expect(screen.getByText(/Set up in Agent → Web search\./)).toBeTruthy()
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull()
  })

  it('shows Code checks first, on as the server says, and saves turning it off', () => {
    registry = LOADED
    const { rerender } = render(<ToolsSettingsPage />)
    expect(screen.getAllByRole('heading', { level: 2 })[0]?.textContent).toBe('Code checks')
    const sw = screen.getByRole('switch', { name: 'Check code after edits' })
    expect(sw.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(sw)
    expect(saved).toEqual([{ enabled: false }])
    rerender(<ToolsSettingsPage />)
    expect(screen.getByRole('switch', { name: 'Check code after edits' }).getAttribute('aria-checked')).toBe('false')
  })

  it('says a failed save and keeps the switch where the server has it', async () => {
    registry = LOADED
    saveFails = true
    render(<ToolsSettingsPage />)
    const sw = screen.getByRole('switch', { name: 'Check code after edits' })
    fireEvent.click(sw)
    await waitFor(() => expect(pushed).toHaveLength(1))
    expect(JSON.stringify(pushed[0])).toContain("Couldn't save the code checks setting")
    expect(sw.getAttribute('aria-checked')).toBe('true')
  })

  it('leaves Code checks out for a server without the switch', () => {
    registry = LOADED
    lsp = { data: {} }
    render(<ToolsSettingsPage />)
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Code checks' })).toBeNull()
  })

  it('lists each checked language with its servers, where they come from and their status', () => {
    registry = LOADED
    lsp = { data: { enabled: true, downloads_enabled: true, languages: LANGUAGES } }
    const { container } = render(<ToolsSettingsPage />)
    const row = (id: string) => container.querySelector(`[data-language="${id}"]`) as HTMLElement
    expect(row('python').textContent).toContain('.py')
    expect(row('python').textContent).toContain('Bundled with OpenAgentd')
    expect(row('python').textContent).toContain('Running · 2 folders')
    expect([...row('python').querySelectorAll('code')].map((c) => c.textContent)).toEqual(['ty', 'ruff'])
    expect(row('typescript').textContent).toContain("Uses the workspace's TypeScript, or one OpenAgentd downloads")
    expect(row('typescript').dataset.status).toBe('ready')
    expect(row('go').textContent).toContain('Found on this computer')
    expect(row('go').textContent).toContain('Ready')
    expect(screen.getByText('Other languages are not checked.')).toBeTruthy()
  })

  it('gives a missing server its install command with a Copy button', () => {
    registry = LOADED
    lsp = { data: { enabled: true, downloads_enabled: true, languages: LANGUAGES } }
    const { container } = render(<ToolsSettingsPage />)
    const c = container.querySelector('[data-language="c"]') as HTMLElement
    expect(c.dataset.status).toBe('missing')
    expect(c.textContent).toContain('Not found')
    expect(c.textContent).toContain('Not installed. Install it with')
    expect(screen.getByText('xcode-select --install').tagName).toBe('CODE')
    expect(screen.getAllByRole('button', { name: 'Copy install command' })).toHaveLength(1)
  })

  it('says OpenAgentd offers the TypeScript download when it is missing', () => {
    registry = LOADED
    const ts = { ...LANGUAGES[1], servers: [{ name: 'typescript-language-server', source: 'missing', install: 'npm install -g typescript-language-server typescript' }] }
    lsp = { data: { enabled: true, downloads_enabled: true, languages: [ts] } }
    const { container } = render(<ToolsSettingsPage />)
    const row = container.querySelector('[data-language="typescript"]') as HTMLElement
    expect(row.textContent).toContain('OpenAgentd offers to download it when the agent edits one, or install it with')
  })

  it('keeps the rows dimmed and reading Off while the switch is off', () => {
    registry = LOADED
    lsp = { data: { enabled: false, languages: LANGUAGES } }
    const { container } = render(<ToolsSettingsPage />)
    const rows = [...container.querySelectorAll<HTMLElement>('[data-language]')]
    expect(rows).toHaveLength(4)
    for (const r of rows) {
      expect(r.dataset.status).toBe('off')
      expect(r.textContent).toContain('Off')
      expect(r.className).toContain('opacity-60')
    }
    expect(screen.queryByText(/Running/)).toBeNull()
  })

  it('opens a tool to its full description only, with no parameter list', () => {
    registry = { data: { tools: TOOLS, skills: [], providers: [], models: [] }, isLoading: false, isError: false, isPlaceholderData: false }
    render(<ToolsSettingsPage />)
    const row = screen.getByRole('button', { name: /^read/ })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/Text comes back verbatim/)).toBeTruthy()
    expect(screen.getByText('offset').tagName).toBe('CODE')
    expect(screen.queryByText('Parameters')).toBeNull()
    expect(screen.queryByRole('definition')).toBeNull()
    // A tool with nothing more to show is not a button.
    expect(screen.queryByRole('button', { name: /^shell/ })).toBeNull()
  })

  it('says the tools did not load and to retry, with the raw error behind Details', () => {
    registry = { data: undefined, isLoading: false, isError: true, error: new Error('GET /registry: 502 Bad Gateway'), refetch: () => {}, isPlaceholderData: false }
    render(<ToolsSettingsPage />)
    expect(screen.getByRole('alert').textContent).toBe("Couldn't load the tools. Check that the server is running, then Retry.")
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByText(/502 Bad Gateway/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from the tools' }))
    expect(screen.getByText(/502 Bad Gateway/)).toBeTruthy()
  })

  it('waits for the real registry instead of showing an empty page', () => {
    registry = { data: { tools: [], skills: [], providers: [], models: [] }, isLoading: false, isError: false, isPlaceholderData: true }
    render(<ToolsSettingsPage />)
    expect(screen.getByRole('status', { name: 'Loading tools' })).toBeTruthy()
  })

  it('puts a tool it does not know under Other, so none is left out', () => {
    const groups = groupTools(TOOLS)
    expect(groups.flatMap((g) => g.tools.map((t) => t.name)).sort()).toEqual(TOOLS.map((t) => t.name).sort())
    expect(groups.at(-1)).toMatchObject({ title: 'Other', tools: [{ name: 'brand_new' }] })
  })
})
