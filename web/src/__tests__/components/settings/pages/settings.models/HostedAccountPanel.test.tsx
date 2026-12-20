import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { HostedModelsState, ProviderInfo } from '@/api/client'
import { HostedAccountPanel } from '@/components/settings/pages/settings.models/HostedAccountPanel'
import { useSettingsStore } from '@/stores/useSettingsStore'

const realFetch = globalThis.fetch

function hosted(overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id: 'hosted-fixture',
    label: 'Hosted fixture',
    description: '',
    kind: 'account',
    credentials: [],
    saved_credentials: {},
    env_var: '',
    env_vars: [],
    oauth_command: '',
    docs_url: '',
    is_configured: true,
    is_saved: true,
    cached_models: [],
    visible_models: [],
    is_disconnected: false,
    public_access: false,
    hosted_notice_accepted: false,
    hosted_account: 'scope-a',
    ...overrides,
  }
}

type Call = { method: string; path: string; body: unknown }

function mockApi(state: HostedModelsState, models: string[] = []) {
  const calls: Call[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = url.replace(/^.*\/api/, '')
    calls.push({ method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(String(init.body)) : null })
    const body = path.endsWith('/models') ? { provider: 'hosted-fixture', models, source: 'provider', state } : path.endsWith('/hosted-notice') ? { provider: 'hosted-fixture', accepted: true } : { providers: [], has_any_configured: false }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return calls
}

function renderPanel(provider: ProviderInfo) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidated: unknown[][] = []
  const original = client.invalidateQueries.bind(client)
  client.invalidateQueries = ((filters?: { queryKey?: unknown[] }) => {
    invalidated.push(filters?.queryKey ?? [])
    return original(filters)
  }) as typeof client.invalidateQueries
  render(
    <QueryClientProvider client={client}>
      <HostedAccountPanel provider={provider} />
    </QueryClientProvider>,
  )
  return { invalidated }
}

let openSettings: ReturnType<typeof mock>

beforeEach(() => {
  openSettings = mock(() => {})
  useSettingsStore.setState({ openSettings } as never)
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

describe('HostedAccountPanel', () => {
  it('sends a signed-out person to the existing sign-in and asks the endpoint nothing', async () => {
    const calls = mockApi('ready', ['m1'])
    renderPanel(hosted({ is_configured: false, hosted_account: null }))
    await userEvent.click(screen.getByRole('button', { name: 'Sign in to check access' }))
    expect(openSettings).toHaveBeenCalledWith('account_devices')
    expect(calls).toEqual([])
  })

  it('offers Use hosted model with the notice when the account has models, and records the choice', async () => {
    const calls = mockApi('ready', ['m1'])
    renderPanel(hosted())
    await userEvent.click(await screen.findByRole('button', { name: 'Use hosted model' }))
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/hosted-notice'))).toBe(true))
    expect(calls.find((c) => c.path.endsWith('/hosted-notice'))).toMatchObject({ method: 'PUT', body: { accepted: true } })
    expect(screen.getByText(/runs online and receives your prompts/)).toBeTruthy()
  })

  it('lets a person who chose it stop, and has the endpoint list the models again when the server holds none', async () => {
    const calls = mockApi('ready', ['m1'])
    const { invalidated } = renderPanel(hosted({ hosted_notice_accepted: true }))
    await waitFor(() => expect(invalidated).toContainEqual(['settings', 'providers']))
    await userEvent.click(screen.getByRole('button', { name: 'Stop using' }))
    await waitFor(() => expect(calls.find((c) => c.path.endsWith('/hosted-notice'))?.body).toEqual({ accepted: false }))
  })

  it('does not offer it to an account without access, and says why in its own words', async () => {
    mockApi('unavailable')
    renderPanel(hosted())
    await screen.findByText("This account doesn't have access to the hosted model.")
    expect(screen.queryByRole('button', { name: 'Use hosted model' })).toBeNull()
  })

  it('says it could not check, not that access is denied, when the service does not answer', async () => {
    mockApi('unreachable')
    renderPanel(hosted())
    await screen.findByText("Can't check access to the hosted model right now.")
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByText(/doesn't have access/)).toBeNull()
  })

  it('does not say it is checking, or ask the endpoint, for a provider hidden from the pickers', async () => {
    const calls = mockApi('ready', ['m1'])
    renderPanel(hosted({ is_disconnected: true }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.queryByText('Checking access…')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Use hosted model' })).toBeNull()
    expect(calls).toEqual([])
  })

  it.each<[HostedModelsState, RegExp]>([
    ['unavailable', /doesn't have access/],
    ['malformed', /answer this app can't read/],
    ['empty', /lists no models/],
  ])('says %s in its own words, not as another answer', async (state, words) => {
    mockApi(state)
    renderPanel(hosted())
    const said = await screen.findByRole('status')
    expect(said.textContent).toMatch(words)
    for (const other of [/doesn't have access/, /answer this app can't read/, /lists no models/]) {
      if (other.source !== words.source) expect(said.textContent).not.toMatch(other)
    }
  })
})
