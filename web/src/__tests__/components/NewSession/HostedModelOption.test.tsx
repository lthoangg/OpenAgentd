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
  provider('hosted-fixture', { kind: 'account', label: 'Free fixture', is_configured: true, hosted_account: 'scope-a', ...overrides })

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

  describe('signed out', () => {
    const guest = { state: 'guest', notice: null }
    const signingIn = { state: 'signing_in', user_code: 'WDJB-MJHT', url: 'https://account.openagentd.dev/device?code=WDJB-MJHT', fingerprint: '7F3A 21C9', expires_in: 600 }
    const connected = { state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 }
    const out = hostedProvider({ is_configured: false, hosted_account: null })
    const signIn = () => screen.findByRole('button', { name: 'Sign in with Google' })

    it('runs the whole sign-in on the card, then chooses the model by itself', async () => {
      const calls = mockApi({
        'GET /cloud/status': guest,
        'POST /cloud/login': signingIn,
        'POST /cloud/login/cancel': connected,
        [MODELS]: models('ready', ['m1']),
        'POST /settings/default-model': { provider_model: 'hosted-fixture:m1', set: true },
        'GET /settings/providers': { providers: [], has_any_configured: false },
      })
      const { rerender } = renderCard([out, ...OTHER])
      await userEvent.click(await signIn())
      expect(await screen.findByText('Finish signing in in your browser')).toBeTruthy()
      expect(calls.find((c) => c.path === '/cloud/login')?.body).toEqual({ server: true, client: true })
      // One thing to do: the other ways to a model step aside.
      expect(screen.queryByRole('button', { name: 'Anthropic' })).toBeNull()
      expect(openSettings).not.toHaveBeenCalled()
      rerender([hostedProvider(), ...OTHER])
      await waitFor(() => expect(calls.filter((c) => c.path === '/settings/default-model').map((c) => c.body)).toEqual([{ provider: 'hosted-fixture' }]))
      expect(useGettingStartedStore.getState().offered).toBe(true)
    })

    it('comes back to every way in when cancelled', async () => {
      mockApi({ 'GET /cloud/status': guest, 'POST /cloud/login': signingIn, 'POST /cloud/login/cancel': guest })
      renderCard([out, ...OTHER])
      await userEvent.click(await signIn())
      await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
      await signIn()
      expect(screen.getByRole('button', { name: 'Anthropic' })).toBeTruthy()
    })

    it('says why a sign-in ended', async () => {
      const ended = { state: 'guest', notice: 'denied' }
      mockApi({ 'GET /cloud/status': guest, 'POST /cloud/login': ended })
      renderCard([out, ...OTHER])
      await userEvent.click(await signIn())
      expect((await screen.findByRole('status')).textContent).not.toBe('')
      expect(await signIn()).toBeTruthy()
    })

    it('opens Settings when the account is on another computer', async () => {
      globalThis.fetch = (async (input: RequestInfo | URL) =>
        String(input).endsWith('/login')
          ? new Response(JSON.stringify({ detail: 'local only' }), { status: 403, headers: { 'Content-Type': 'application/json' } })
          : new Response(JSON.stringify(guest), { headers: { 'Content-Type': 'application/json' } })) as typeof fetch
      renderCard([out, ...OTHER])
      await userEvent.click(await signIn())
      await waitFor(() => expect(openSettings).toHaveBeenCalledWith('account_devices'))
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })

  it('offers it, with no key needed, only once the endpoint lists a model', async () => {
    mockApi({ [MODELS]: models('ready', ['any-id-the-endpoint-uses']) })
    renderCard([hostedProvider(), ...OTHER])
    expect((await screen.findByRole('status')).textContent).toBe('Checking access…')
    await screen.findByRole('button', { name: 'Use free model' })
    expect(option()?.textContent).toContain('No API key needed.')
    // The id is the endpoint's, not something this screen shows or invents.
    expect(option()?.textContent).not.toContain('any-id-the-endpoint-uses')
    // Everyone can still pick another.
    expect(screen.getByRole('button', { name: 'ChatGPT' })).toBeTruthy()
  })

  it('says free access is not open yet, with the waitlist, and checks again', async () => {
    const answers = [models('unavailable'), models('ready', ['m1'])]
    mockApi({ [MODELS]: () => answers.shift() })
    renderCard([hostedProvider(), ...OTHER])
    await screen.findByText("You're signed in. Free access isn't open for this account yet")
    expect(screen.getByRole('button', { name: 'Join the waitlist' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'OpenAI' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await screen.findByRole('button', { name: 'Use free model' })
  })

  it.each<HostedModelsState>(['empty', 'malformed', 'signed_out'])('says it could not reach the model, not a denial, when the answer is %s', async (state) => {
    mockApi({ [MODELS]: models(state) })
    renderCard([hostedProvider(), ...OTHER])
    await screen.findByText("Couldn't reach the free model. Your account is ready.")
    expect(option()?.textContent).not.toMatch(/isn't open|waitlist/)
  })

  it('says it could not check, and retries, when the service does not answer: not a denial', async () => {
    let answers = [models('unreachable'), models('ready', ['m1'])]
    const calls = mockApi({ [MODELS]: () => answers.shift() })
    renderCard([hostedProvider(), ...OTHER])
    await screen.findByText("Couldn't reach the free model. Your account is ready.")
    expect(option()?.textContent).not.toMatch(/isn't open|waitlist/i)
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByRole('button', { name: 'Use free model' })
    expect(calls.length).toBe(2)
  })

  it('makes it the default model, with no other step', async () => {
    const calls = mockApi({
      [MODELS]: models('ready', ['m1']),
      'POST /settings/default-model': { provider_model: 'hosted-fixture:m1', set: true },
      'GET /settings/providers': { providers: [], has_any_configured: false },
    })
    renderCard([hostedProvider(), ...OTHER])
    await userEvent.click(await screen.findByRole('button', { name: 'Use free model' }))
    await waitFor(() => expect(calls.some((c) => c.path === '/settings/default-model')).toBe(true))
    const writes = calls.filter((c) => c.method !== 'GET' && c.path !== '/settings/providers/hosted-fixture/models')
    expect(writes.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/settings/default-model', { provider: 'hosted-fixture' }],
    ])
  })

  it("does not show one account's answer to the next", async () => {
    const answers: Record<string, unknown> = {}
    let account = 'scope-a'
    mockApi({ [MODELS]: () => answers[account] })
    answers['scope-a'] = models('ready', ['m1'])
    answers['scope-b'] = models('unavailable')
    const { rerender } = renderCard([hostedProvider({ hosted_account: 'scope-a' }), ...OTHER])
    await screen.findByRole('button', { name: 'Use free model' })
    account = 'scope-b'
    rerender([hostedProvider({ hosted_account: 'scope-b' }), ...OTHER])
    // The first account's offer is gone at once, and the second is asked.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Use free model' })).toBeNull())
    await screen.findByRole('button', { name: 'Join the waitlist' })
    // Signed out in between: nothing asked, the sign-in is offered.
    rerender([hostedProvider({ is_configured: false, hosted_account: null }), ...OTHER])
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeTruthy()
  })

  it('stays out of the way when the person hid it', () => {
    const calls = mockApi({})
    renderCard([hostedProvider({ is_disconnected: true }), ...OTHER])
    expect(option()).toBeNull()
    expect(calls).toEqual([])
  })

  it('offers nothing when the card is for connecting another model: the hosted model is not the one it waits for', async () => {
    const calls = mockApi({})
    const anthropic = provider('anthropic')
    renderCard([hostedProvider(), anthropic, ...OTHER], { status: 'needs-provider', model: 'anthropic:m1', provider: anthropic })
    expect(option()).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(option()).toBeNull()
    expect(calls).toEqual([])
  })
})
