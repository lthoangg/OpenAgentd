import { TEXT } from '@/components/ui/panel-tokens'
import { describe, expect, it, mock } from 'bun:test'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'

import { ModelsSettingsPage } from '@/components/settings/pages/settings.models'
import { eagerlyWarmProviderModels } from '@/components/settings/pages/settings.models/eagerModels'
import { queryKeys } from '@/queries'
import {
  providerRow,
  providersHandler,
  renderModelsPage as renderPage,
  useModelsPageServer,
} from '@/__tests__/helpers/settings/models-page'
import { renderWithQuery, testQueryClient } from '@/__tests__/helpers/settings/query'

const server = useModelsPageServer({ defaultUsage: true, stubBrowser: true })

describe('ModelsSettingsPage', () => {
  it('warms configured provider models in parallel then invalidates registry once', async () => {
    const queryClient = testQueryClient()
    const provider = (id: string) => providerRow(id, { description: id })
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
      providersHandler([providerRow('codex', { label: 'Codex', description: 'Codex OAuth provider', kind: 'oauth', is_configured: false, is_reachable: false })]),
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
      providersHandler([providerRow('copilot', { label: 'Copilot', description: 'Copilot OAuth provider', kind: 'oauth', is_configured: false, is_saved: false, is_reachable: false })]),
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
      providersHandler([providerRow('codex', { label: 'Codex', description: 'Codex OAuth provider', kind: 'oauth', is_configured: false, is_saved: false, is_reachable: null })]),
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
        provider_model: 'openai:gpt-6-sol',
        set: true,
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
      providersHandler([providerRow('openai', { label: 'OpenAI', description: 'OpenAI provider', env_var: 'OPENAI_API_KEY' })]),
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
      providersHandler([providerRow('openai', { label: 'OpenAI', description: 'OpenAI provider', env_var: 'OPENAI_API_KEY', cached_models: ['old-model'] })]),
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
      providersHandler([
        providerRow('openai', {
          label: 'OpenAI',
          description: 'OpenAI provider',
          env_var: 'OPENAI_API_KEY',
          cached_models: ['gpt-5', 'free-model'],
          model_costs: {
            'gpt-5': { input: 1.25, output: 10, cache_read: 0.125 },
            'free-model': { input: 0, output: 0 },
          },
        }),
      ]),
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
      providersHandler([providerRow('opencode', { label: 'OpenCode Zen', description: 'Curated coding models through the OpenCode Zen gateway.', env_var: 'OPENCODE_ZEN_API_KEY', docs_url: 'https://opencode.ai/docs/zen/', is_configured: false, is_saved: false, is_reachable: null })], false),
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
      providersHandler([providerRow('anthropic', { label: 'Anthropic', description: 'Anthropic provider', env_var: 'ANTHROPIC_API_KEY', cached_models: ['old-model'] })]),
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
      providersHandler([providerRow('anthropic', { label: 'Anthropic', description: 'Anthropic provider', env_var: 'ANTHROPIC_API_KEY', is_configured: false, is_reachable: false, cached_models: ['old-model'] })], false),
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
      providersHandler([providerRow('opencode-go', { label: 'OpenCode Go', description: 'Open coding models through the OpenCode Go subscription.', env_var: 'OPENCODE_GO_API_KEY', docs_url: 'https://opencode.ai/docs/go/', is_configured: false, is_saved: false, is_reachable: null })], false),
    )
    const queryClient = testQueryClient({}, { retry: false })
    queryClient.setQueryData(queryKeys.settings.providerModels('opencode-go'), {
      provider: 'opencode-go',
      models: ['stale-go-model'],
      source: 'provider',
    })

    renderWithQuery(<ModelsSettingsPage />, queryClient)

    expect(await screen.findByText('OpenCode Go')).toBeTruthy()
    expect(screen.queryByText(/Models · \d+ available/)).toBeNull()
  })

  it('shows active usage for any connected OAuth provider', async () => {
    server.use(
      providersHandler([providerRow('plugin-oauth', { label: 'Plugin OAuth', description: 'OAuth provider plugin', kind: 'oauth' })]),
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
    // Opening Settings reads no usage; Refresh does.
    expect(screen.queryByText('42% used')).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh usage for Provider sign-in' }))
    await waitFor(() => expect(screen.getByText('42% used')).toBeTruthy())
    expect(screen.queryByText('Usage')).toBeNull()
    expect(screen.getByText('Model A')).toBeTruthy()
    expect(screen.getByText('Live')).toBeTruthy()
  })

  it('asks for no usage when a provider opens, only when Refresh is pressed', async () => {
    const hits: string[] = []
    server.use(
      providersHandler([
        providerRow('one', { label: 'One', description: 'd', kind: 'oauth' }),
        providerRow('two', { label: 'Two', description: 'd', kind: 'oauth' }),
      ]),
      http.get('http://localhost/api/settings/providers/:id/usage', ({ params }) => {
        hits.push(String(params.id))
        return HttpResponse.json({ provider: params.id, limits: [] })
      }),
    )
    renderPage()
    const one = await screen.findByRole('button', { name: /^One/ })
    await new Promise((r) => setTimeout(r, 50))
    expect(hits).toEqual([])
    fireEvent.click(one)
    await screen.findByText('Usage not checked yet. Press Refresh to read it.')
    await new Promise((r) => setTimeout(r, 50))
    expect(hits).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Refresh usage for Provider sign-in' }))
    await waitFor(() => expect(hits).toEqual(['one']))
    fireEvent.click(one)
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
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh usage for OpenRouter' }))
    await waitFor(() => expect(screen.getByText('OpenRouter Credits')).toBeTruthy())
    expect(screen.getByText('Credits available')).toBeTruthy()
    expect(screen.getByText('$42.50')).toBeTruthy()
    expect(screen.getByText('Pay-as-you-go')).toBeTruthy()
  })

  describe('Provider rows', () => {
    const provider = providerRow

    function useProviders(list: ReturnType<typeof providerRow>[]) {
      server.use(providersHandler(list))
    }

    it('lists several providers collapsed, and opens one on demand', async () => {
      useProviders([
        provider('Alpha', { description: 'Alpha blurb' }),
        provider('Bravo', { description: 'Bravo blurb', is_configured: false, is_saved: false, is_reachable: null }),
      ])
      renderPage()
      const alpha = await screen.findByRole('button', { name: /^Alpha/ })
      expect(alpha.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByText('Alpha blurb')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Test' })).toBeNull()

      fireEvent.click(alpha)
      expect(alpha.getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByText('Alpha blurb')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy()
      // Bravo stays closed
      expect(screen.getByRole('button', { name: /^Bravo/ }).getAttribute('aria-expanded')).toBe('false')
    })

    it('opens the row by itself when the list holds only one provider', async () => {
      useProviders([provider('Alpha', { description: 'Alpha blurb' })])
      renderPage()
      const alpha = await screen.findByRole('button', { name: /^Alpha/ })
      expect(alpha.getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByText('Alpha blurb')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy()
    })

    it('shows status chips and sublines in the row header', async () => {
      useProviders([
        provider('Alpha', { cached_models: ['m1', 'm2'] }),
        provider('Bravo', { is_configured: false, is_saved: true, is_reachable: false }),
        provider('Delta', { is_configured: false, is_saved: false, is_reachable: null }),
        provider('Echo', { kind: 'oauth' }),
        provider('Foxtrot', { kind: 'local', is_configured: false, is_saved: false, is_reachable: null }),
      ])
      renderPage()
      const header = async (name: string) => screen.findByRole('button', { name: new RegExp(`^${name}`) })
      const chipText = (el: HTMLElement) => el.querySelector('[data-slot="chip"]')?.textContent
      const connectText = (el: HTMLElement) => el.querySelector('[data-provider-connect]')?.textContent

      const alpha = await header('Alpha')
      expect(chipText(alpha)).toBe('Connected')
      expect(alpha.textContent).toContain('API key · 2 models')
      expect(chipText(await header('Bravo'))).toBe('Unreachable')
      // One not set up says what to do, Connect, not what it is not.
      const delta = await header('Delta')
      expect(chipText(delta)).toBeUndefined()
      expect(connectText(delta)).toBe('Connect')
      const echo = await header('Echo')
      expect(echo.textContent).toContain('Sign-in')
      expect(connectText(await header('Foxtrot'))).toBe('Connect')
      expect((await header('Foxtrot')).textContent).toContain('Self-hosted server')
    })

    it('puts the status chip under the subline on phones, beside it from md', async () => {
      useProviders([provider('Charlie', { is_configured: false, is_reachable: false }), provider('Delta')])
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
      const row = await screen.findByRole('button', { name: /^Charlie/ })
      const name = within(row).getByText('Charlie')
      expect(name.className).toContain(TEXT.label)
      expect(name.className).not.toContain('text-sm')
      expect((row.querySelector('[data-provider-subline]') as HTMLElement).className).toContain('text-meta')
    })

    it('lists the connected ones first, then the ones to add, with no status or type filter', async () => {
      useProviders([
        provider('Alpha'),
        provider('Echo', { kind: 'oauth' }),
        provider('Bravo', { is_configured: false, is_saved: true, is_reachable: false }),
        provider('Delta', { is_configured: false, is_saved: false, is_reachable: null }),
      ])
      renderPage()
      const connected = await screen.findByRole('region', { name: 'Connected 3' })
      // A saved one that does not answer is still yours: it stays with the connected ones.
      expect(Array.from(connected.querySelectorAll('[data-provider]')).map((row) => row.getAttribute('data-provider'))).toEqual(['Alpha', 'Echo', 'Bravo'])
      const add = screen.getByRole('region', { name: 'Add a provider 1' })
      expect(within(add).getByRole('button', { name: /Delta/ })).toBeTruthy()
      expect(screen.queryByRole('radiogroup', { name: 'Filter by status' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Filter by type' })).toBeNull()
    })

    it('lists the hosted model with the connected ones only once it lists models for the account', async () => {
      const hosted = (cached_models: string[]) => provider('agentd', { kind: 'account', hosted_account: 'scope-a', hosted_notice_accepted: true, cached_models })
      useProviders([provider('Alpha'), hosted([])])
      const view = renderPage()
      // Signed in is not access: no models, so not connected, and no Connected chip.
      const connected = await screen.findByRole('region', { name: 'Connected 1' })
      expect(connected.querySelector('[data-provider="agentd"]')).toBeNull()
      const row = within(screen.getByRole('region', { name: /^Add a provider/ })).getByRole('button', { name: /agentd/ })
      expect(row.querySelector('[data-slot="chip"]')).toBeNull()
      view.unmount()

      useProviders([provider('Alpha'), hosted(['model-a'])])
      renderPage()
      const withModels = await screen.findByRole('region', { name: 'Connected 2' })
      expect(withModels.querySelector('[data-provider="agentd"]')).not.toBeNull()
    })

    it('shows a few providers to add, then Show N more', async () => {
      useProviders([
        provider('Alpha'),
        ...['Delta', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo'].map((id) => provider(id, { is_configured: false, is_saved: false, is_reachable: null })),
      ])
      renderPage()
      const add = await screen.findByRole('region', { name: 'Add a provider 6' })
      expect(within(add).queryByRole('button', { name: /Juliet/ })).toBeNull()
      fireEvent.click(within(add).getByRole('button', { name: 'Show 2 more' }))
      expect(within(add).getByRole('button', { name: /Juliet/ })).toBeTruthy()
      expect(within(add).getByRole('button', { name: /Kilo/ })).toBeTruthy()
      expect(within(add).queryByRole('button', { name: /Show \d+ more/ })).toBeNull()
    })

    it('filters every group from one field at the top, and says when none match', async () => {
      useProviders([
        provider('Alpha'),
        provider('Kite', { is_disconnected: true }),
        ...['Delta', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo'].map((id) => provider(id, { is_configured: false, is_saved: false, is_reachable: null })),
      ])
      renderPage()
      const field = await screen.findByPlaceholderText('Filter 8 providers')
      fireEvent.change(field, { target: { value: 'ki' } })
      // A group with no match drops out; the others keep only what matches.
      expect(screen.queryByRole('region', { name: /^Connected/ })).toBeNull()
      expect(within(screen.getByRole('region', { name: 'Hidden from pickers 1' })).getByRole('button', { name: /Kite/ })).toBeTruthy()
      const add = screen.getByRole('region', { name: 'Add a provider 1' })
      expect(within(add).getByRole('button', { name: /Kilo/ })).toBeTruthy()

      fireEvent.change(field, { target: { value: 'alp' } })
      expect(within(screen.getByRole('region', { name: 'Connected 1' })).getByRole('button', { name: /Alpha/ })).toBeTruthy()

      fireEvent.change(field, { target: { value: 'zzz' } })
      expect(screen.getByText('Nothing matches')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
      expect(screen.getByRole('button', { name: /Delta/ })).toBeTruthy()
    })

    it('finds a provider by one of its models, and opens it on those models', async () => {
      useProviders([
        provider('Alpha', { cached_models: ['large-4', 'medium-4', 'small-4'] }),
        provider('Bravo', { cached_models: ['gpt-5'] }),
      ])
      renderPage()
      fireEvent.change(await screen.findByPlaceholderText('Filter 2 providers'), { target: { value: 'large' } })
      const connected = screen.getByRole('region', { name: 'Connected 1' })
      const alpha = within(connected).getByRole('button', { name: /^Alpha/ })
      expect(alpha.textContent).toContain('1 model matches')
      fireEvent.click(alpha)
      expect(within(connected).getByText('Alpha:large-4')).toBeTruthy()
      expect(within(connected).queryByText('Alpha:medium-4')).toBeNull()
    })

    it('sets an open provider apart as its own card, keeping the rest together', async () => {
      useProviders([provider('Alpha'), provider('Bravo'), provider('Charlie')])
      renderPage()
      const connected = await screen.findByRole('region', { name: 'Connected 3' })
      const frames = () => Array.from(connected.querySelectorAll('[data-provider-frame]')) as HTMLElement[]
      expect(frames().filter((f) => f.className.includes('mt-2'))).toHaveLength(0)
      const bravo = within(connected).getByRole('button', { name: /^Bravo/ })
      fireEvent.click(bravo)
      const [a, b, c] = frames()
      expect(b.getAttribute('data-provider-frame')).toBe('open')
      // Bravo: rounded on both ends with space above; Charlie starts a new card.
      expect(a.className).toContain('rounded-b-surface')
      expect(b.className).toContain('mt-2')
      expect(b.className).toContain('rounded-t-surface')
      expect(b.className).toContain('rounded-b-surface')
      expect(c.className).toContain('mt-2')
      // The same row element: opening never remounts it, so focus stays.
      expect(within(connected).getByRole('button', { name: /^Bravo/ })).toBe(bravo)
    })

    it('opens a provider to add when Connect is chosen, with its key form', async () => {
      useProviders([provider('Alpha'), provider('Delta', { is_configured: false, is_saved: false, is_reachable: null })])
      renderPage()
      const delta = await screen.findByRole('button', { name: /Delta/ })
      expect(delta.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(delta)
      expect(delta.getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByText('Delta provider')).toBeTruthy()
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
      expect(await screen.findByRole('button', { name: /^Alpha/ })).toBeTruthy()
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
      expect(await screen.findByRole('button', { name: /^Alpha/ })).toBeTruthy()
      expect(screen.queryByText("Couldn't load your models.")).toBeNull()
    })
  })

  describe('Hidden ones', () => {
    const provider = providerRow

    function useMixedProviders() {
      server.use(
        providersHandler([
          provider('Bravo', { is_disconnected: true }),
          provider('Alpha'),
          provider('Charlie', { is_disconnected: true }),
          provider('Delta', { is_configured: false, is_saved: false, is_reachable: null }),
          provider('Echo'),
        ]),
      )
    }

    it('lists hidden ones in their own group, with no chip', async () => {
      useMixedProviders()
      renderPage()
      const connected = await screen.findByRole('region', { name: 'Connected 2' })
      expect(Array.from(connected.querySelectorAll('[data-provider]')).map((row) => row.getAttribute('data-provider'))).toEqual(['Alpha', 'Echo'])
      const hidden = screen.getByRole('region', { name: 'Hidden from pickers 2' })
      expect(Array.from(hidden.querySelectorAll('[data-provider]')).map((row) => row.getAttribute('data-provider'))).toEqual(['Bravo', 'Charlie'])
      expect(hidden.querySelectorAll('[data-slot="chip"]')).toHaveLength(0)
      expect(hidden.querySelectorAll('[data-provider-connect]')).toHaveLength(0)
      expect(screen.getByRole('region', { name: 'Add a provider 1' })).toBeTruthy()
    })
  })
})
