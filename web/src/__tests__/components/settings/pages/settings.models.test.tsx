import { TEXT } from '@/components/ui/panel-tokens'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from '@/__tests__/msw'

import { ToastStack } from '@/components/ToastStack'
import { ModelsSettingsPage } from '@/components/settings/pages/settings.models'
import { eagerlyWarmProviderModels } from '@/components/settings/pages/settings.models/eagerModels'
import { queryKeys } from '@/queries'
import type { ProvidersListBody } from '@/api/client'
import { useToastStore } from '@/stores/useToastStore'

const server = setupServer()
let originalFetch: typeof fetch | undefined
const originalOpen = window.open
const openMock = mock(() => null)

Object.defineProperty(navigator, 'clipboard', {
  value: {
    writeText: mock(async () => undefined),
  },
  configurable: true,
})

beforeEach(() => {
  useToastStore.setState({ toasts: [] })
  ;(navigator.clipboard.writeText as ReturnType<typeof mock>).mockClear()
  openMock.mockClear()
  window.open = openMock
  server.listen()
  server.use(
    http.get('http://localhost/api/settings/providers/:id/usage', ({ params }) =>
      HttpResponse.json({ provider: params.id, limits: [] }),
    ),
  )
  originalFetch = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && input.startsWith('/')) {
      return originalFetch?.(`http://localhost${input}`, init) ?? Promise.reject(new Error('fetch unavailable'))
    }
    return originalFetch?.(input, init) ?? Promise.reject(new Error('fetch unavailable'))
  }) as typeof fetch
})

afterEach(() => {
  server.resetHandlers()
  useToastStore.setState({ toasts: [] })
  if (originalFetch) globalThis.fetch = originalFetch
  originalFetch = undefined
  window.open = originalOpen
  server.close()
})

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <ModelsSettingsPage />
      <ToastStack />
    </QueryClientProvider>,
  )
}

describe('ModelsSettingsPage', () => {
  it('warms configured provider models in parallel then invalidates registry once', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const provider = (id: string): ProvidersListBody['providers'][number] => ({
      id, label: id, description: id, kind: 'api_key', credentials: [],
      saved_credentials: {}, env_var: '', env_vars: [], oauth_command: '', docs_url: '',
      is_configured: true, is_saved: true, is_reachable: true, cached_models: [],
      visible_models: [], is_disconnected: false, supports_fast_mode: false, public_access: false,
    })
    const originalInvalidate = queryClient.invalidateQueries.bind(queryClient)
    const invalidate = mock((...args: unknown[]) => originalInvalidate(...args as Parameters<typeof queryClient.invalidateQueries>)) as unknown as typeof queryClient.invalidateQueries
    queryClient.invalidateQueries = invalidate
    globalThis.fetch = mock(async (...args: unknown[]) => {
      const input = args[0]
      const url = String(input)
      if (url.includes('/broken/')) throw new Error('unavailable')
      const id = url.includes('/first/') ? 'first' : 'second'
      return new Response(JSON.stringify({ provider: id, models: [`${id}-model`], source: 'provider' }))
    }) as typeof fetch

    await eagerlyWarmProviderModels([provider('first'), provider('broken'), provider('second')], queryClient)

    expect(queryClient.getQueryData(queryKeys.settings.providerModels('first'))).toEqual({
      provider: 'first', models: ['first-model'], source: 'provider',
    })
    expect(queryClient.getQueryData(queryKeys.settings.providerModels('second'))).toEqual({
      provider: 'second', models: ['second-model'], source: 'provider',
    })
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.agentFiles.registry() })
  })

  it('shows Connected for saved Codex OAuth when model listing fails', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'codex',
            label: 'Codex',
            description: 'Codex OAuth provider',
            kind: 'oauth',
            credentials: [],
            env_var: '',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            is_configured: false,
            is_saved: true,
            is_reachable: false,
            cached_models: [],
            visible_models: [],
          },
        ],
      })),
      http.post('http://localhost/api/settings/providers/codex/models', () => HttpResponse.json({
        provider: 'codex',
        models: ['gpt-5'],
        source: 'provider',
      })),
    )

    renderPage()

    expect(await screen.findByText('Codex')).toBeTruthy()
    expect(screen.getAllByText('Connected').length).toBeGreaterThan(0)
    expect(screen.queryByText('Unreachable')).toBeNull()
    expect(screen.queryByText('Failed')).toBeNull()
    // A saved OAuth token whose listing failed must stay retryable — the
    // daemon re-uses the stored token, there is nothing for the user to retype.
    expect(screen.getByRole('button', { name: 'Test' }).getAttribute('disabled')).toBeNull()
  })

  it('shows GitHub device-code copy for Copilot OAuth', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'copilot',
            label: 'Copilot',
            description: 'Copilot OAuth provider',
            kind: 'oauth',
            credentials: [],
            env_var: '',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            is_configured: false,
            is_saved: false,
            is_reachable: false,
            cached_models: [],
            visible_models: [],
          },
        ],
      })),
      http.get('http://localhost/api/auth/copilot/login*', () => new HttpResponse(
        'event: device_code\ndata: {"user_code":"ABCD-1234","verification_uri":"https://github.com/login/device"}\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      )),
    )

    renderPage()

    expect(await screen.findByText('Copilot')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

    expect(await screen.findByText('ABCD-1234')).toBeTruthy()
    expect(screen.getByText('Enter it on GitHub to let Copilot in. Keep this window open until you have signed in.')).toBeTruthy()
    const copyCode = screen.getByLabelText('Copy code')
    // Touch size comes from the one floor every Button gets on a coarse pointer (index.css).
    expect(copyCode.getAttribute('data-slot')).toBe('button')
    fireEvent.click(copyCode)
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('ABCD-1234'))
    expect(screen.getByRole('button', { name: 'Open the sign-in page' }).getAttribute('data-slot')).toBe('button')
    expect(screen.queryByText(/personal ChatGPT account/)).toBeNull()
  })

  it('keeps OAuth dialog connected when mobile reports load failed after success', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'codex',
            label: 'Codex',
            description: 'Codex OAuth provider',
            kind: 'oauth',
            credentials: [],
            env_var: '',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            is_configured: false,
            is_saved: false,
            is_reachable: null,
            cached_models: [],
            visible_models: [],
          },
        ],
      })),
      http.get('http://localhost/api/auth/codex/login', () => new Response(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder()
            controller.enqueue(encoder.encode('event: success\ndata: {"suggested_model":"codex:gpt-5.4"}\n\n'))
            window.setTimeout(() => controller.error(new TypeError('Load failed')), 0)
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )),
      http.post('http://localhost/api/settings/default-model', () => HttpResponse.json({
        agents_updated: [],
      })),
    )

    renderPage()

    expect(await screen.findByText('Codex')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: /Connect/i }).at(-1)!)

    expect(await screen.findByText('Signed in.')).toBeTruthy()
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByText('Load failed')).toBeNull()
  })

  it('keeps provider model rows and copy actions touch-sized before desktop compact sizing', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'openai',
            label: 'OpenAI',
            description: 'OpenAI provider',
            kind: 'api_key',
            credentials: [],
            env_var: 'OPENAI_API_KEY',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            is_configured: true,
            is_saved: true,
            is_reachable: true,
            cached_models: [],
            visible_models: [],
          },
        ],
      })),
      http.post('http://localhost/api/settings/providers/openai/models', () => HttpResponse.json({
        provider: 'openai',
        models: ['gpt-test'],
        source: 'provider',
      })),
    )

    renderPage()

    expect(await screen.findByText('OpenAI')).toBeTruthy()
    await waitFor(() => expect(screen.getByText(/· 1 available/)).toBeTruthy())
    const toggle = screen.getByRole('button', { name: /Models · 1 available/i })
    expect(toggle.className).toContain('min-h-9')
    expect(toggle.className).toContain('md:min-h-0')

    fireEvent.click(toggle)
    expect(screen.getByText('openai:gpt-test')).toBeTruthy()
    const copy = screen.getByLabelText('Copy openai:gpt-test')
    expect(copy.closest('li')?.className).toContain('min-h-9')
    // 24px, 36px on touch (Review panel audit R12), shown at rest.
    expect(copy.className).toContain('size-6')
    expect(copy.className).toContain('pointer-coarse:size-9')
  })

  it('shows cached models already returned by the providers payload', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'openai',
            label: 'OpenAI',
            description: 'OpenAI provider',
            kind: 'api_key',
            credentials: [],
            env_var: 'OPENAI_API_KEY',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            is_configured: true,
            is_saved: true,
            is_reachable: true,
            cached_models: ['old-model'],
            visible_models: [],
          },
        ],
      })),
      http.post('http://localhost/api/settings/providers/openai/models', () => HttpResponse.json({
        provider: 'openai',
        models: ['new-model'],
        source: 'provider',
      })),
    )

    renderPage()

    expect(await screen.findByText('OpenAI')).toBeTruthy()
    await waitFor(() => expect(screen.getByText(/· 1 available/i)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Models · 1 available/i }))
    expect(await screen.findByText('openai:new-model')).toBeTruthy()
  })

  it('shows model prices in the model listing', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'openai',
            label: 'OpenAI',
            description: 'OpenAI provider',
            kind: 'api_key',
            credentials: [],
            env_var: 'OPENAI_API_KEY',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            is_configured: true,
            is_saved: true,
            is_reachable: true,
            cached_models: ['gpt-5', 'free-model'],
            visible_models: [],
            model_costs: {
              'gpt-5': { input: 1.25, output: 10, cache_read: 0.125 },
              'free-model': { input: 0, output: 0 },
            },
          },
        ],
      })),
      http.post('http://localhost/api/settings/providers/openai/models', () => HttpResponse.json({
        provider: 'openai',
        models: ['gpt-5', 'free-model'],
        model_costs: {
          'gpt-5': { input: 1.25, output: 10, cache_read: 0.125 },
          'free-model': { input: 0, output: 0 },
        },
        source: 'provider',
      })),
    )

    renderPage()

    expect(await screen.findByText('OpenAI')).toBeTruthy()
    await waitFor(() => expect(screen.getByText(/· 2 available/i)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Models · 2 available/i }))
    expect(await screen.findByText('openai:gpt-5')).toBeTruthy()
    expect(screen.getByText('$1.25 in · $10 out / 1M')).toBeTruthy()
    expect(screen.getByText('Free')).toBeTruthy()
  })

  it('requires an API key for OpenCode Zen and disables listing without credentials', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: false,
        providers: [
          {
            id: 'opencode',
            label: 'OpenCode Zen',
            description: 'Curated coding models through the OpenCode Zen gateway.',
            kind: 'api_key',
            credentials: [],
            saved_credentials: {},
            env_var: 'OPENCODE_ZEN_API_KEY',
            env_vars: [],
            oauth_command: '',
            docs_url: 'https://opencode.ai/docs/zen/',
            public_access: false,
            is_configured: false,
            is_saved: false,
            is_reachable: null,
            cached_models: [],
            visible_models: [],
            is_disconnected: false,
            supports_fast_mode: false,
          },
        ],
      })),
    )

    renderPage()

    expect(await screen.findByText('OpenCode Zen')).toBeTruthy()
    expect(screen.queryByText(/Free models are available without an API key/i)).toBeNull()
    // Nothing is stored yet, so there is nothing to test: the form has one button.
    expect(screen.queryByRole('button', { name: 'Test' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'List models' })).toBeNull()
  })

  it('refreshes models for a saved api-key provider without retyping the key', async () => {
    const requestBodies: unknown[] = []
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'anthropic',
            label: 'Anthropic',
            description: 'Anthropic provider',
            kind: 'api_key',
            credentials: [],
            saved_credentials: {},
            env_var: 'ANTHROPIC_API_KEY',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            public_access: false,
            is_configured: true,
            is_saved: true,
            is_reachable: true,
            cached_models: ['old-model'],
            visible_models: [],
            is_disconnected: false,
            supports_fast_mode: false,
          },
        ],
      })),
      http.post('http://localhost/api/settings/providers/anthropic/models', async ({ request }) => {
        requestBodies.push(await request.json())
        return HttpResponse.json({
          provider: 'anthropic',
          models: ['fresh-model'],
          source: 'provider',
        })
      }),
    )

    renderPage()

    expect(await screen.findByText('Anthropic')).toBeTruthy()
    const testKey = screen.getByRole('button', { name: 'Test' })
    expect(testKey.getAttribute('disabled')).toBeNull()

    fireEvent.click(testKey)

    // The daemon re-uses the stored key when the request carries none.
    await waitFor(() => expect(requestBodies).toContainEqual({ api_key: '' }))
    // A successful listing auto-expands the models panel.
    expect(await screen.findByRole('button', { name: /Models · 1 available/i })).toBeTruthy()
    expect(await screen.findByText('anthropic:fresh-model')).toBeTruthy()
  })

  it('refreshes models for a saved provider whose stored key stopped working', async () => {
    const requestBodies: unknown[] = []
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: false,
        providers: [
          {
            id: 'anthropic',
            label: 'Anthropic',
            description: 'Anthropic provider',
            kind: 'api_key',
            credentials: [],
            saved_credentials: {},
            env_var: 'ANTHROPIC_API_KEY',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            public_access: false,
            is_configured: false,
            is_saved: true,
            is_reachable: false,
            cached_models: ['old-model'],
            visible_models: [],
            is_disconnected: false,
            supports_fast_mode: false,
          },
        ],
      })),
      http.post('http://localhost/api/settings/providers/anthropic/models', async ({ request }) => {
        requestBodies.push(await request.json())
        return HttpResponse.json({
          provider: 'anthropic',
          models: ['fresh-model'],
          source: 'provider',
        })
      }),
    )

    renderPage()

    expect(await screen.findByText('Anthropic')).toBeTruthy()
    const testKey = screen.getByRole('button', { name: 'Test' })
    expect(testKey.getAttribute('disabled')).toBeNull()

    fireEvent.click(testKey)

    await waitFor(() => expect(requestBodies).toContainEqual({ api_key: '' }))
    // A successful listing auto-expands the models panel.
    expect(await screen.findByRole('button', { name: /Models · 1 available/i })).toBeTruthy()
    expect(await screen.findByText('anthropic:fresh-model')).toBeTruthy()
  })

  it('hides stale OpenCode Go models when no Go key is configured', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: false,
        providers: [
          {
            id: 'opencode-go',
            label: 'OpenCode Go',
            description: 'Open coding models through the OpenCode Go subscription.',
            kind: 'api_key',
            credentials: [],
            saved_credentials: {},
            env_var: 'OPENCODE_GO_API_KEY',
            env_vars: [],
            oauth_command: '',
            docs_url: 'https://opencode.ai/docs/go/',
            public_access: false,
            is_configured: false,
            is_saved: false,
            is_reachable: null,
            cached_models: [],
            visible_models: [],
            is_disconnected: false,
            supports_fast_mode: false,
          },
        ],
      })),
    )
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    queryClient.setQueryData(queryKeys.settings.providerModels('opencode-go'), {
      provider: 'opencode-go',
      models: ['stale-go-model'],
      source: 'provider',
    })

    render(
      <QueryClientProvider client={queryClient}>
        <ModelsSettingsPage />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('OpenCode Go')).toBeTruthy()
    expect(screen.queryByText(/Models · \d+ available/)).toBeNull()
  })

  it('shows active usage for any connected OAuth provider', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'plugin-oauth',
            label: 'Plugin OAuth',
            description: 'OAuth provider plugin',
            kind: 'oauth',
            credentials: [],
            env_var: '',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            is_configured: true,
            is_saved: true,
            is_reachable: true,
            cached_models: [],
            visible_models: [],
          },
        ],
      })),
      http.post('http://localhost/api/settings/providers/plugin-oauth/models', () => HttpResponse.json({
        provider: 'plugin-oauth',
        models: ['model-a'],
        source: 'provider',
      })),
      http.get('http://localhost/api/settings/providers/plugin-oauth/usage', () => HttpResponse.json({
        provider: 'plugin-oauth',
        limits: [
          {
            limit_id: 'model-a',
            limit_name: 'Model A',
            plan_type: 'Live',
            primary: { used_percent: 42, resets_at: null, window_minutes: null },
          },
        ],
      })),
    )

    renderPage()

    expect(await screen.findByText('Plugin OAuth')).toBeTruthy()
    // A lone provider opens by itself; usage lives in one sign-in row, not an outer block.
    await waitFor(() => expect(screen.getByText('Provider sign-in')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('42% used')).toBeTruthy())
    expect(screen.queryByText('Usage')).toBeNull()
    expect(screen.getByText('Model A')).toBeTruthy()
    expect(screen.getByText('Live')).toBeTruthy()
  })

  it('does not poll usage for a collapsed provider', async () => {
    const hits: string[] = []
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'one', label: 'One', description: 'd', kind: 'oauth', credentials: [], saved_credentials: {},
            env_var: '', env_vars: [], oauth_command: '', docs_url: '', is_configured: true, is_saved: true,
            is_reachable: true, cached_models: [], visible_models: [], is_disconnected: false,
            supports_fast_mode: false, public_access: false,
          },
          {
            id: 'two', label: 'Two', description: 'd', kind: 'oauth', credentials: [], saved_credentials: {},
            env_var: '', env_vars: [], oauth_command: '', docs_url: '', is_configured: true, is_saved: true,
            is_reachable: true, cached_models: [], visible_models: [], is_disconnected: false,
            supports_fast_mode: false, public_access: false,
          },
        ],
      })),
      http.get('http://localhost/api/settings/providers/:id/usage', ({ params }) => {
        hits.push(String(params.id))
        return HttpResponse.json({ provider: params.id, limits: [] })
      }),
    )
    renderPage()
    const one = await screen.findByRole('button', { name: /One/ })
    await new Promise((r) => setTimeout(r, 50))
    expect(hits).toEqual([])
    fireEvent.click(one)
    await waitFor(() => expect(hits).toEqual(['one']))
    fireEvent.click(one)
    await new Promise((r) => setTimeout(r, 50))
    expect(hits).toEqual(['one'])
  })

  it('shows active usage and credits for a configured API key provider', async () => {
    server.use(
      http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
        has_any_configured: true,
        providers: [
          {
            id: 'openrouter',
            label: 'OpenRouter',
            description: 'OpenRouter provider',
            kind: 'api_key',
            credentials: [{ name: 'OPENROUTER_API_KEY', label: 'API Key', secret: true }],
            saved_credentials: { OPENROUTER_API_KEY: 'sk-or-***' },
            env_var: 'OPENROUTER_API_KEY',
            env_vars: [],
            oauth_command: '',
            docs_url: '',
            is_configured: true,
            is_saved: true,
            is_reachable: true,
            cached_models: [],
            visible_models: [],
          },
        ],
      })),
      http.post('http://localhost/api/settings/providers/openrouter/models', () => HttpResponse.json({
        provider: 'openrouter',
        models: ['openai/gpt-5'],
        source: 'provider',
      })),
      http.get('http://localhost/api/settings/providers/openrouter/usage', () => HttpResponse.json({
        provider: 'openrouter',
        limits: [
          {
            limit_id: 'openrouter',
            limit_name: 'OpenRouter Credits',
            plan_type: 'Pay-as-you-go',
            credits: {
              has_credits: true,
              unlimited: false,
              balance: '$42.50',
            },
          },
        ],
      })),
    )

    renderPage()

    expect(await screen.findByText('OpenRouter')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('OpenRouter Credits')).toBeTruthy())
    expect(screen.getByText('Credits available')).toBeTruthy()
    expect(screen.getByText('$42.50')).toBeTruthy()
    expect(screen.getByText('Pay-as-you-go')).toBeTruthy()
  })

  describe('Provider rows', () => {
    const provider = (
      id: string,
      overrides: Partial<ProvidersListBody['providers'][number]> = {},
    ): ProvidersListBody['providers'][number] => ({
      id, label: id, description: `${id} provider`, kind: 'api_key', credentials: [],
      saved_credentials: {}, env_var: '', env_vars: [], oauth_command: '', docs_url: '',
      is_configured: true, is_saved: true, is_reachable: true, cached_models: [],
      visible_models: [], is_disconnected: false, supports_fast_mode: false, public_access: false,
      ...overrides,
    })

    function useProviders(list: ProvidersListBody['providers']) {
      server.use(
        http.get('http://localhost/api/settings/providers', () => HttpResponse.json({ has_any_configured: true, providers: list })),
      )
    }

    it('lists several providers collapsed, and opens one on demand', async () => {
      useProviders([
        provider('Alpha', { description: 'Alpha blurb' }),
        provider('Bravo', { description: 'Bravo blurb', is_configured: false, is_saved: false, is_reachable: null }),
      ])
      renderPage()
      const alpha = await screen.findByRole('button', { name: /Alpha/ })
      expect(alpha.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByText('Alpha blurb')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Test' })).toBeNull()

      fireEvent.click(alpha)
      expect(alpha.getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByText('Alpha blurb')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy()
      // Bravo stays closed
      expect(screen.getByRole('button', { name: /Bravo/ }).getAttribute('aria-expanded')).toBe('false')
    })

    it('opens the row by itself when the list holds only one provider', async () => {
      useProviders([provider('Alpha', { description: 'Alpha blurb' })])
      renderPage()
      const alpha = await screen.findByRole('button', { name: /Alpha/ })
      expect(alpha.getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByText('Alpha blurb')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy()
    })

    it('shows status chips and sublines in the row header', async () => {
      useProviders([
        provider('Alpha', { cached_models: ['m1', 'm2'] }),
        provider('Bravo', { is_configured: false, is_saved: true, is_reachable: false }),
        provider('Charlie', { is_disconnected: true }),
        provider('Delta', { is_configured: false, is_saved: false, is_reachable: null }),
        provider('Echo', { kind: 'oauth' }),
        provider('Foxtrot', { kind: 'local', is_configured: false, is_saved: false, is_reachable: null }),
      ])
      renderPage()
      const header = async (name: string) => screen.findByRole('button', { name: new RegExp(name) })
      const chipText = (el: HTMLElement) => el.querySelector('[data-slot="chip"]')?.textContent

      const alpha = await header('Alpha')
      expect(chipText(alpha)).toBe('Connected')
      expect(alpha.textContent).toContain('API key · 2 models')
      expect(chipText(await header('Bravo'))).toBe('Unreachable')
      expect(chipText(await header('Charlie'))).toBe('Hidden from pickers')
      expect(chipText(await header('Delta'))).toBe('Not connected')
      const echo = await header('Echo')
      expect(echo.textContent).toContain('Sign-in')
      expect(chipText(await header('Foxtrot'))).toBe('Not detected')
      expect((await header('Foxtrot')).textContent).toContain('Local server')
    })

    it('puts the status chip under the subline on phones, beside it from md', async () => {
      useProviders([provider('Charlie', { is_disconnected: true }), provider('Delta')])
      renderPage()
      const row = await screen.findByRole('button', { name: /Charlie/ })
      const grid = row.querySelector('[data-slot="chip"]')?.parentElement?.parentElement as HTMLElement
      // One chip, placed by the row's grid: one column (under the text) on phones, two from md.
      expect(row.querySelectorAll('[data-slot="chip"]')).toHaveLength(1)
      expect(grid.className).toContain('grid-cols-1')
      expect(grid.className).toContain('md:grid-cols-[minmax(0,1fr)_auto]')
      // The subline is not squeezed to one truncated line on phones.
      expect((row.querySelector('[data-provider-subline]') as HTMLElement).className).toContain('md:truncate')
    })

    it('names a provider at the row-title size every Settings row uses, its subline a step down', async () => {
      useProviders([provider('Charlie')])
      renderPage()
      const row = await screen.findByRole('button', { name: /Charlie/ })
      const name = within(row).getByText('Charlie')
      expect(name.className).toContain(TEXT.label)
      expect(name.className).not.toContain('text-sm')
      expect((row.querySelector('[data-provider-subline]') as HTMLElement).className).toContain('text-meta')
    })

    it('offers one filter, All or Connected, and no type picker', async () => {
      useProviders([
        provider('Alpha'),
        provider('Echo', { kind: 'oauth' }),
        provider('Delta', { is_configured: false, is_saved: false, is_reachable: null }),
      ])
      renderPage()
      const filter = await screen.findByRole('radiogroup', { name: 'Filter by status' })
      expect(Array.from(filter.querySelectorAll('[role="radio"]')).map((el) => el.textContent)).toEqual(['All 3', 'Connected 2'])
      expect(screen.queryByRole('button', { name: 'Filter by type' })).toBeNull()

      fireEvent.click(screen.getByRole('radio', { name: 'Connected 2' }))
      expect(screen.getByRole('button', { name: /Echo/ })).toBeTruthy()
      expect(screen.queryByRole('button', { name: /Delta/ })).toBeNull()
    })

    it('shows a loading skeleton while the providers load', async () => {
      server.use(
        http.get('http://localhost/api/settings/providers', async () => {
          await new Promise((resolve) => setTimeout(resolve, 100))
          return HttpResponse.json({ has_any_configured: true, providers: [provider('Alpha')] })
        }),
      )
      renderPage()
      expect(screen.getByRole('status', { name: 'Loading models' })).toBeTruthy()
      expect(await screen.findByRole('button', { name: /Alpha/ })).toBeTruthy()
      expect(screen.queryByRole('status', { name: 'Loading models' })).toBeNull()
    })

    it('shows an error callout with Retry when the providers fail to load, and recovers', async () => {
      let calls = 0
      server.use(
        http.get('http://localhost/api/settings/providers', () => {
          calls += 1
          if (calls === 1) return HttpResponse.json({ detail: 'boom' }, { status: 500 })
          return HttpResponse.json({ has_any_configured: true, providers: [provider('Alpha')] })
        }),
      )
      renderPage()
      const callout = (await screen.findByText("Couldn't load your models.")).closest('[data-load-error]') as HTMLElement
      fireEvent.click(within(callout).getByRole('button', { name: 'Retry' }))
      expect(await screen.findByRole('button', { name: /Alpha/ })).toBeTruthy()
      expect(screen.queryByText("Couldn't load your models.")).toBeNull()
    })
  })

  describe('Hidden ones', () => {
    const provider = (
      id: string,
      overrides: Partial<ProvidersListBody['providers'][number]> = {},
    ): ProvidersListBody['providers'][number] => ({
      id, label: id, description: `${id} provider`, kind: 'api_key', credentials: [],
      saved_credentials: {}, env_var: '', env_vars: [], oauth_command: '', docs_url: '',
      is_configured: true, is_saved: true, is_reachable: true, cached_models: [],
      visible_models: [], is_disconnected: false, supports_fast_mode: false, public_access: false,
      ...overrides,
    })

    function useMixedProviders() {
      server.use(
        http.get('http://localhost/api/settings/providers', () => HttpResponse.json({
          has_any_configured: true,
          providers: [
            provider('Alpha'),
            provider('Bravo', { is_disconnected: true }),
            provider('Charlie', { is_disconnected: true }),
            provider('Delta', { is_configured: false, is_saved: false, is_reachable: null }),
          ],
        })),
      )
    }

    const segments = () =>
      Array.from(screen.getByRole('radiogroup', { name: 'Filter by status' }).querySelectorAll('[role="radio"]')).map((el) => el.textContent)

    it('keeps hidden ones out of the filter: a link under the list says how many', async () => {
      useMixedProviders()
      renderPage()
      expect(await screen.findByText('Alpha')).toBeTruthy()

      expect(segments()).toEqual(['All 4', 'Connected 1'])
      expect(screen.getByRole('radio', { name: 'All 4' }).getAttribute('aria-checked')).toBe('true')
      expect(screen.getByRole('button', { name: '2 hidden' })).toBeTruthy()
      // The count is the segment's; the page header no longer repeats it.
      expect(screen.queryByText('1 connected')).toBeNull()
    })

    it('shows only the hidden ones from the link, with a segment that says so, and All goes back', async () => {
      useMixedProviders()
      renderPage()
      expect(await screen.findByText('Alpha')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: '2 hidden' }))
      expect(segments()).toEqual(['All 4', 'Connected 1', 'Hidden 2'])
      expect(screen.getByRole('radio', { name: 'Hidden 2' }).getAttribute('aria-checked')).toBe('true')
      expect(screen.queryByRole('button', { name: '2 hidden' })).toBeNull()
      expect(screen.queryByText('Alpha')).toBeNull()
      expect(screen.queryByText('Delta')).toBeNull()
      expect(screen.getByText('Bravo')).toBeTruthy()
      expect(screen.getByText('Charlie')).toBeTruthy()

      fireEvent.click(screen.getByRole('radio', { name: 'All 4' }))
      expect(screen.getByText('Alpha')).toBeTruthy()
      expect(screen.getByText('Delta')).toBeTruthy()
      expect(segments()).toEqual(['All 4', 'Connected 1'])
    })

    it('composes Hidden with the search box', async () => {
      useMixedProviders()
      renderPage()
      expect(await screen.findByText('Alpha')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: '2 hidden' }))
      fireEvent.change(screen.getByPlaceholderText('Filter providers…'), { target: { value: 'brav' } })
      expect(screen.getByText('Bravo')).toBeTruthy()
      expect(screen.queryByText('Charlie')).toBeNull()
    })
  })
})
