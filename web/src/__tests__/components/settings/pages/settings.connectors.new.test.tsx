import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'

import { ToastStack } from '@/components/ToastStack'
import { NewConnectorPage } from '@/components/settings/pages/settings.connectors.new'
import { renderWithQuery, testQueryClient } from '@/__tests__/helpers/settings/query'
import { useSettingsServer } from '@/__tests__/helpers/settings/server'

const server = useSettingsServer()

afterEach(cleanup)

function renderPage(onCreated: (name: string) => void = () => {}) {
  return renderWithQuery(
    <>
      <NewConnectorPage onBack={() => {}} onCreated={onCreated} />
      <ToastStack />
    </>,
    testQueryClient({}, { retry: false }),
  )
}

const address = () => screen.getByRole('textbox', { name: /^Address/ }) as HTMLInputElement
const name = () => screen.getByRole('textbox', { name: /^Name/ }) as HTMLInputElement

describe('NewConnectorPage', () => {
  it('asks how it connects, with a web address chosen and nothing filled in', () => {
    renderPage()
    expect(screen.getByText('New connector')).toBeTruthy()
    const how = screen.getByRole('radiogroup', { name: 'How does it connect?' })
    expect(how).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'A web address' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: 'A program on this computer' }).getAttribute('aria-checked')).toBe('false')
    expect(address().value).toBe('')
    expect(name().value).toBe('')
    expect(name().placeholder).toBe('Filled in from the address')
    // No program template, and no protocol names on the first screen.
    expect(screen.queryByDisplayValue('npx')).toBeNull()
    expect(screen.queryByText(/stdio|MCP/)).toBeNull()
  })

  it('shows no error and no save bar before anything is typed', () => {
    renderPage()
    expect(screen.queryByText(/is required/)).toBeNull()
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
  })

  it('fills the name in from the address until a name is typed', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.type(address(), 'https://mcp.notion.com/mcp')
    expect(name().value).toBe('notion')

    await user.clear(name())
    await user.type(name(), 'work-notion')
    await user.clear(address())
    await user.type(address(), 'https://mcp.linear.app/sse')
    expect(name().value).toBe('work-notion')
  })

  it('creates a connector from an address alone, with sign-in on', async () => {
    const user = userEvent.setup()
    let sent: unknown = null
    server.use(
      http.post('http://localhost/api/mcp/servers', async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({
          name: 'notion', transport: 'http', enabled: true, state: 'auth_required', error: null, tool_names: [], started_at: null,
        })
      }),
    )
    const created: string[] = []
    renderPage((n) => created.push(n))
    await user.type(address(), 'https://mcp.notion.com/mcp')
    expect(screen.getByRole('switch', { name: 'Needs sign-in' }).getAttribute('aria-checked')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Create connector' }))

    await waitFor(() => expect(created).toEqual(['notion']))
    expect(sent).toEqual({
      name: 'notion',
      server: {
        transport: 'http',
        url: 'https://mcp.notion.com/mcp',
        headers: {},
        oauth: { client_id: null, client_secret: null },
        enabled: true,
      },
    })
    expect(await screen.findByText('Created "notion"')).toBeTruthy()
  })

  it('shows the program fields, and only those, for a program on this computer', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('radio', { name: 'A program on this computer' }))
    expect(screen.getByRole('textbox', { name: /^Command/ })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: /^Arguments/ })).toBeTruthy()
    expect(screen.getByText('Environment variables')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: /^Address/ })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Needs sign-in' })).toBeNull()
    expect(name().placeholder).toBe('filesystem')
    // Choosing an answer is not an edit: no error and no save bar until something is typed.
    expect(screen.queryByText(/is required/)).toBeNull()
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()

    await user.type(screen.getByRole('textbox', { name: /^Command/ }), 'npx')
    expect(await screen.findByRole('region', { name: 'Unsaved changes' })).toBeTruthy()
    expect(screen.getAllByText('Name is required.').length).toBeGreaterThan(0)
  })
})
