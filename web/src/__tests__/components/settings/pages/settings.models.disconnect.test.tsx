/**
 * Tests for provider disconnect/reconnect in ProviderCard and ModelsSettingsPage.
 *
 * Covers:
 * - "Hide from pickers" appears only for connected (or unreachable) providers
 * - Clicking it calls PUT /providers/{id}/disconnect and shows a "Hidden from pickers" chip
 * - Clicking "Show in pickers" calls the endpoint with disconnected=false and restores "Connected"
 * - Models panel is hidden while hidden from pickers
 * - Pre-fetch skips disconnected providers
 */

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'

import {
  providerRow,
  providersHandler,
  renderModelsPage as renderPage,
  useModelsPageServer,
  type ProviderRow,
} from '@/__tests__/helpers/settings/models-page'
import { useToastStore } from '@/stores/useToastStore'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

/** The status chip texts currently on the page. */
const chipTexts = () => Array.from(document.querySelectorAll('[data-slot="chip"]')).map((chip) => chip.textContent)

const server = useModelsPageServer()
afterEach(cleanup)

/** OpenAI, connected by API key; `overrides` say how it differs. */
const makeProvider = (overrides: Partial<ProviderRow> = {}) =>
  providerRow('openai', { label: 'OpenAI', description: 'OpenAI provider', env_var: 'OPENAI_API_KEY', ...overrides })

// ── tests ─────────────────────────────────────────────────────────────────────

describe('ProviderCard — hide / show', () => {
  it('shows Hide from pickers button for a connected provider', async () => {
    server.use(
      providersHandler([makeProvider()]),
    )
    renderPage()
    expect(await screen.findByRole('button', { name: 'Hide from pickers' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Hide' })).toBeNull()
  })

  it('shows Hide from pickers button for an unreachable provider', async () => {
    server.use(
      providersHandler([makeProvider({ is_configured: false, is_saved: true, is_reachable: false })]),
    )
    renderPage()
    // "Unreachable" chip + Hide from pickers button must both be present
    expect(await screen.findByText('Unreachable')).toBeTruthy()
    expect(screen.queryByText('Failed')).toBeNull()
    expect(screen.getByRole('button', { name: 'Hide from pickers' })).toBeTruthy()
  })

  it('does not show Hide from pickers button for an unconfigured provider', async () => {
    server.use(
      providersHandler([makeProvider({ is_configured: false, is_saved: false, is_reachable: null })], false),
    )
    renderPage()
    await screen.findByText('OpenAI')
    // The only provider opens by itself, so its form's Connect is the one on screen.
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDefined()
    expect(screen.queryByText('Not connected')).toBeNull()
    expect(screen.queryByRole('button', { name: /Hide from pickers/i })).toBeNull()
  })

  it('calls PUT /disconnect with disconnected=true on click', async () => {
    const disconnectRequests: unknown[] = []
    server.use(
      providersHandler([makeProvider()]),
      http.put('http://localhost/api/settings/providers/openai/disconnect', async ({ request }) => {
        disconnectRequests.push(await request.json())
        return HttpResponse.json({ provider: 'openai', is_disconnected: true })
      }),
      // invalidation re-fetch
      providersHandler([makeProvider({ is_disconnected: true })]),
    )

    renderPage()
    const btn = await screen.findByRole('button', { name: 'Hide from pickers' })
    fireEvent.click(btn)

    await waitFor(() => expect(disconnectRequests).toHaveLength(1))
    expect(disconnectRequests[0]).toEqual({ disconnected: true })
  })

  it('moves a provider to Hidden from pickers after hiding, with no chip', async () => {
    server.use(
      providersHandler([makeProvider()], true, { once: true }),
      http.put('http://localhost/api/settings/providers/openai/disconnect', () =>
        HttpResponse.json({ provider: 'openai', is_disconnected: true }),
      ),
      providersHandler([makeProvider({ is_disconnected: true })]),
    )

    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Hide from pickers' }))
    // The group says it; the row carries no chip.
    expect(await screen.findByRole('region', { name: 'Hidden from pickers 1' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: /^Connected/ })).toBeNull()
    expect(chipTexts()).toEqual([])
  })

  it('shows Show in pickers button when provider is hidden', async () => {
    server.use(
      providersHandler([makeProvider({ is_disconnected: true })]),
    )
    renderPage()
    expect(await screen.findByRole('button', { name: 'Show in pickers' })).toBeTruthy()
    expect(chipTexts()).toEqual([])
  })

  it('calls PUT /disconnect with disconnected=false on Show in pickers click', async () => {
    const reconnectRequests: unknown[] = []
    server.use(
      providersHandler([makeProvider({ is_disconnected: true })]),
      http.put('http://localhost/api/settings/providers/openai/disconnect', async ({ request }) => {
        reconnectRequests.push(await request.json())
        return HttpResponse.json({ provider: 'openai', is_disconnected: false })
      }),
      providersHandler([makeProvider({ is_disconnected: false })]),
    )

    renderPage()
    const btn = await screen.findByRole('button', { name: 'Show in pickers' })
    fireEvent.click(btn)

    await waitFor(() => expect(reconnectRequests).toHaveLength(1))
    expect(reconnectRequests[0]).toEqual({ disconnected: false })
  })

  it('hides models panel when provider is disconnected', async () => {
    server.use(
      providersHandler([makeProvider({ cached_models: ['gpt-5'], is_disconnected: true })]),
    )
    renderPage()
    await screen.findByText('OpenAI')
    // The "Models · N available" toggle must not appear
    expect(screen.queryByRole('button', { name: /Models · \d+ available/i })).toBeNull()
  })

  it('shows models panel when provider is connected', async () => {
    server.use(
      providersHandler([makeProvider({ cached_models: ['gpt-5'], is_disconnected: false })]),
      http.post('http://localhost/api/settings/providers/openai/models', () =>
        HttpResponse.json({ provider: 'openai', models: ['gpt-5'], source: 'provider' }),
      ),
    )
    renderPage()
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Models · 1 available/i })).toBeTruthy(),
    )
  })

  it('shows a success toast after hiding', async () => {
    server.use(
      http.get(
        'http://localhost/api/settings/providers',
        () => HttpResponse.json({ has_any_configured: true, providers: [makeProvider()] }),
        { once: true },
      ),
      http.put('http://localhost/api/settings/providers/openai/disconnect', () =>
        HttpResponse.json({ provider: 'openai', is_disconnected: true }),
      ),
      providersHandler([makeProvider({ is_disconnected: true })]),
    )

    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Hide from pickers' }))
    // The toast title; the status chip says the same once the list refetches
    expect((await screen.findAllByText('Hidden from pickers')).length).toBeGreaterThan(0)
    expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Hidden from pickers')
    expect(screen.queryByText('Provider hidden')).toBeNull()
  })

  it('shows a success toast after showing', async () => {
    server.use(
      http.get(
        'http://localhost/api/settings/providers',
        () =>
          HttpResponse.json({
            has_any_configured: true,
            providers: [makeProvider({ is_disconnected: true })],
          }),
        { once: true },
      ),
      http.put('http://localhost/api/settings/providers/openai/disconnect', () =>
        HttpResponse.json({ provider: 'openai', is_disconnected: false }),
      ),
      providersHandler([makeProvider({ is_disconnected: false })]),
    )

    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Show in pickers' }))
    expect(await screen.findByText('Shown in pickers')).toBeTruthy()
    expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Shown in pickers')
    expect(screen.queryByText('Provider visible')).toBeNull()
  })
})
