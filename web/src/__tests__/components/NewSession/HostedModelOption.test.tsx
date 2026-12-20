import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { HostedModelsState, ProviderInfo } from '@/api/client'
import { ModelSetupCard } from '@/components/NewSession/ModelSetupCard'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useToastStore } from '@/stores/useToastStore'

const realFetch = globalThis.fetch

function provider(id: string, overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id,
    label: `${id} label`,
    description: '',
    kind: 'api_key',
    credentials: [],
    saved_credentials: {},
    env_var: '',
    env_vars: [],
    oauth_command: '',
    docs_url: '',
    is_configured: false,
    is_saved: false,
    cached_models: [],
    visible_models: [],
    is_disconnected: false,
    public_access: false,
    stored_credentials: [],
    env_pinned: false,
    ...overrides,
  }
}

/** The hosted model as the server lists it: the id and the models are arbitrary here. */
const hostedProvider = (overrides: Partial<ProviderInfo> = {}) =>
  provider('hosted-fixture', { kind: 'account', label: 'Free fixture', is_configured: true, hosted_notice_accepted: false, hosted_account: 'scope-a', ...overrides })

type Call = { method: string; path: string; body: Record<string, unknown> | null }

/** Answers by `METHOD path`; a function answers each call in turn. */
function mockApi(responses: Record<string, unknown | (() => unknown)>) {
  const calls: Call[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = url.replace(/^.*\/api/, '')
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null })
    const answer = responses[`${method} ${path}`]
    if (answer === undefined) return new Response(JSON.stringify({ detail: `unexpected ${method} ${path}` }), { status: 500 })
    const body = typeof answer === 'function' ? (answer as () => unknown)() : answer
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return calls
}

const models = (state: HostedModelsState, ids: string[] = []) => ({ provider: 'hosted-fixture', models: ids, source: 'provider', state })
const MODELS = 'POST /settings/providers/hosted-fixture/models'

function renderCard(providers: ProviderInfo[], readiness: Parameters<typeof ModelSetupCard>[0]['readiness'] = { status: 'needs-model' }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (list: ProviderInfo[]) => (
    <QueryClientProvider client={client}>
      <ModelSetupCard readiness={readiness} providers={list} onOpenProviders={() => {}} />
    </QueryClientProvider>
  )
  const view = render(ui(providers))
  return { rerender: (list: ProviderInfo[]) => view.rerender(ui(list)) }
}

const OTHER = [provider('anthropic'), provider('openai'), provider('codex', { kind: 'oauth' })]
const option = () => screen.queryByTestId('hosted-model-option')

let openSettings: ReturnType<typeof mock>

beforeEach(() => {
  useToastStore.setState({ toasts: [] })
  useGettingStartedStore.setState({ offered: false, profile: false })
  openSettings = mock(() => {})
  useSettingsStore.setState({ openSettings } as never)
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

describe('the hosted model on the model setup card', () => {
  it('is not mentioned when the server does not have it', () => {
    renderCard(OTHER)
    expect(option()).toBeNull()
    expect(screen.getByRole('button', { name: 'Anthropic' })).toBeTruthy()
  })

  it('asks a signed-out person to sign in with the existing sign-in, and asks the endpoint nothing', async () => {
    const calls = mockApi({})
    renderCard([hostedProvider({ is_configured: false, hosted_account: null }), ...OTHER])
    expect((await screen.findByTestId('hosted-model-option')).textContent).toContain('Needs an OpenAgentd account')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in to check access' }))
    expect(openSettings).toHaveBeenCalledWith('account_devices')
    expect(calls).toEqual([])
  })

  it('offers it, with where the prompts go, only once the endpoint lists a model', async () => {
    mockApi({ [MODELS]: models('ready', ['any-id-the-endpoint-uses']) })
    renderCard([hostedProvider(), ...OTHER])
    expect((await screen.findByRole('status')).textContent).toBe('Checking access…')
    await screen.findByRole('button', { name: 'Use hosted model' })
    // Before first use: it runs online and gets the prompts and what they carry.
    expect(option()?.textContent).toContain('It runs online and receives your prompts, and any files or tool output in a request.')
    // The id is the endpoint's, not something this screen shows or invents.
    expect(option()?.textContent).not.toContain('any-id-the-endpoint-uses')
    // Everyone can still pick another.
    expect(screen.getByRole('button', { name: 'ChatGPT' })).toBeTruthy()
  })

  it.each<[HostedModelsState, string[]]>([
    ['unavailable', []],
    ['empty', []],
    ['malformed', []],
    ['signed_out', []],
  ])('shows nothing for an account whose answer is %s: no model is known to exist', async (state, ids) => {
    const calls = mockApi({ [MODELS]: models(state, ids) })
    renderCard([hostedProvider(), ...OTHER])
    await waitFor(() => expect(calls.length).toBe(1))
    await waitFor(() => expect(option()).toBeNull())
    expect(screen.queryByRole('button', { name: 'Use hosted model' })).toBeNull()
    expect(screen.getByRole('button', { name: 'OpenAI' })).toBeTruthy()
  })

  it('says it could not check, and retries, when the service does not answer: not a denial', async () => {
    let answers = [models('unreachable'), models('ready', ['m1'])]
    const calls = mockApi({ [MODELS]: () => answers.shift() })
    renderCard([hostedProvider(), ...OTHER])
    await screen.findByText("Can't check access to the hosted model right now.")
    expect(option()?.textContent).not.toMatch(/access to the beta|doesn't have access/i)
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByRole('button', { name: 'Use hosted model' })
    expect(calls.length).toBe(2)
  })

  it('records the notice, then makes it the default model', async () => {
    const calls = mockApi({
      [MODELS]: models('ready', ['m1']),
      'PUT /settings/providers/hosted-fixture/hosted-notice': { provider: 'hosted-fixture', accepted: true },
      'POST /settings/default-model': { provider_model: 'hosted-fixture:m1', set: true },
      'GET /settings/providers': { providers: [], has_any_configured: false },
    })
    renderCard([hostedProvider(), ...OTHER])
    await userEvent.click(await screen.findByRole('button', { name: 'Use hosted model' }))
    await waitFor(() => expect(calls.some((c) => c.path === '/settings/default-model')).toBe(true))
    const writes = calls.filter((c) => c.method !== 'GET' && c.path !== '/settings/providers/hosted-fixture/models')
    expect(writes.map((c) => [c.method, c.path, c.body])).toEqual([
      ['PUT', '/settings/providers/hosted-fixture/hosted-notice', { accepted: true }],
      ['POST', '/settings/default-model', { provider: 'hosted-fixture' }],
    ])
  })

  it('only records the notice when an agent already names the model', async () => {
    const calls = mockApi({
      [MODELS]: models('ready', ['m1']),
      'PUT /settings/providers/hosted-fixture/hosted-notice': { provider: 'hosted-fixture', accepted: true },
      'GET /settings/providers': { providers: [], has_any_configured: false },
    })
    const free = hostedProvider()
    renderCard([free, ...OTHER], { status: 'needs-provider', model: 'hosted-fixture:m1', provider: free })
    await userEvent.click(await screen.findByRole('button', { name: 'Use hosted model' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    expect(calls.some((c) => c.path === '/settings/default-model')).toBe(false)
  })

  it("does not show one account's answer to the next", async () => {
    const answers: Record<string, unknown> = {}
    let account = 'scope-a'
    mockApi({ [MODELS]: () => answers[account] })
    answers['scope-a'] = models('ready', ['m1'])
    answers['scope-b'] = models('unavailable')
    const { rerender } = renderCard([hostedProvider({ hosted_account: 'scope-a' }), ...OTHER])
    await screen.findByRole('button', { name: 'Use hosted model' })
    account = 'scope-b'
    rerender([hostedProvider({ hosted_account: 'scope-b' }), ...OTHER])
    // The first account's offer is gone at once, and the second is asked.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Use hosted model' })).toBeNull())
    await waitFor(() => expect(option()).toBeNull())
    // Signed out in between: nothing asked, the sign-in is offered.
    rerender([hostedProvider({ is_configured: false, hosted_account: null }), ...OTHER])
    expect(screen.getByRole('button', { name: 'Sign in to check access' })).toBeTruthy()
  })

  it('stays out of the way when the person hid it', () => {
    const calls = mockApi({})
    renderCard([hostedProvider({ is_disconnected: true }), ...OTHER])
    expect(option()).toBeNull()
    expect(calls).toEqual([])
  })

  it('offers nothing when the card is for connecting another model: a notice saved there would change nothing', async () => {
    const calls = mockApi({})
    const anthropic = provider('anthropic')
    renderCard([hostedProvider(), anthropic, ...OTHER], { status: 'needs-provider', model: 'anthropic:m1', provider: anthropic })
    expect(option()).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(option()).toBeNull()
    expect(calls).toEqual([])
  })
})
