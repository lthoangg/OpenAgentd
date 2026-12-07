/**
 * Settings → Tools lists every built-in tool, grouped, and offers nothing to
 * change: they are all always on.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const TOOLS = [
  {
    name: 'read',
    description: 'Read a file or list a folder.',
    details: 'Text comes back verbatim. Use `offset` and `limit` for more.',
  },
  { name: 'shell', description: 'Run a command.' },
  { name: 'team', description: 'Start copies of the agent that work in the background.' },
  { name: 'web_search', description: 'Search the public web.' },
  { name: 'brand_new', description: 'A tool this page does not know yet.' },
]
let registry: Record<string, unknown> = {}
mock.module('@/queries', () => ({ useRegistryQuery: () => registry }))

const { ToolsSettingsPage, groupTools } = await import('@/components/settings/pages/settings.tools')

afterEach(cleanup)

describe('ToolsSettingsPage', () => {
  it('lists every tool under its group, with no switch or Save', () => {
    registry = { data: { tools: TOOLS, skills: [], providers: [], models: [] }, isLoading: false, isError: false, isPlaceholderData: false }
    render(<ToolsSettingsPage />)
    for (const t of TOOLS) expect(screen.getByText(t.name)).toBeTruthy()
    for (const heading of ['Files', 'Commands and web', 'Planning and teamwork', 'Other']) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
    }
    expect(screen.getByText(/Set up in Settings → Web search\./)).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull()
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
