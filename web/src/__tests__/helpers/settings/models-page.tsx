/**
 * The Models settings page under a mock server: provider rows as the server
 * sends them, the page with its toasts, and the per-test server lifecycle.
 */
import { afterEach, beforeEach, mock } from 'bun:test'
import type { QueryClient } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { setupServer } from '@/__tests__/msw'

import type { ProvidersListBody } from '@/api/client'
import { ToastStack } from '@/components/ToastStack'
import { ModelsSettingsPage } from '@/components/settings/pages/settings.models'
import { useToastStore } from '@/stores/useToastStore'
import { renderWithQuery, testQueryClient } from './query'

export type ProviderRow = ProvidersListBody['providers'][number]

/** A connected API-key provider named `id`; `overrides` say how it differs. */
export const providerRow = (id: string, overrides: Partial<ProviderRow> = {}): ProviderRow => ({
  id, label: id, description: `${id} provider`, kind: 'api_key', credentials: [],
  saved_credentials: {}, env_var: '', env_vars: [], oauth_command: '', docs_url: '',
  is_configured: true, is_saved: true, is_reachable: true, cached_models: [],
  visible_models: [], is_disconnected: false, supports_fast_mode: false, public_access: false,
  ...overrides,
})

/**
 * Registers this file's server lifecycle: listen before each test, relative
 * `/api` fetches sent to it, toasts cleared, and the handlers reset after.
 * `defaultUsage` answers every provider's usage with no limits; `stubBrowser`
 * replaces `window.open` and the clipboard with mocks.
 */
export function useModelsPageServer({ defaultUsage = false, stubBrowser = false } = {}) {
  const server = setupServer()
  let originalFetch: typeof fetch | undefined
  const originalOpen = window.open
  const openMock = mock(() => null)
  if (stubBrowser) {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: mock(async () => undefined) }, configurable: true })
  }

  beforeEach(() => {
    useToastStore.setState({ toasts: [] })
    if (stubBrowser) {
      ;(navigator.clipboard.writeText as ReturnType<typeof mock>).mockClear()
      openMock.mockClear()
      window.open = openMock
    }
    server.listen()
    if (defaultUsage) {
      server.use(
        http.get('http://localhost/api/settings/providers/:id/usage', ({ params }) =>
          HttpResponse.json({ provider: params.id, limits: [] }),
        ),
      )
    }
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
    if (stubBrowser) window.open = originalOpen
    server.close()
  })

  return server
}

/** A handler that answers `GET /settings/providers` with `providers`. */
export function providersHandler(providers: ProviderRow[], hasAnyConfigured = true, options?: { once?: boolean }) {
  return http.get('http://localhost/api/settings/providers', () => HttpResponse.json({ has_any_configured: hasAnyConfigured, providers }), options)
}

/** The page and its toast stack, with retries off. */
export function renderModelsPage(client: QueryClient = testQueryClient({}, { retry: false })) {
  return renderWithQuery(
    <>
      <ModelsSettingsPage />
      <ToastStack />
    </>,
    client,
  )
}
