import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, renderHook } from '@testing-library/react'
import { queryKeys, useRegistryQuery, useUpdateAgentSettingsMutation } from '@/queries'
import type { ProvidersListBody } from '@/api/client'
import { jsonResponse, noRetryClient, pendingFetch, queryWrapper } from '@/__tests__/helpers/rest/query'

type Provider = ProvidersListBody['providers'][number]

/** A connected OpenAI-style provider with cached models; `over` changes what a test is about. */
function provider(over: Partial<Provider>): Provider {
  return {
    id: 'openai',
    label: 'OpenAI',
    description: 'OpenAI',
    kind: 'api_key',
    credentials: [],
    saved_credentials: {},
    env_var: 'OPENAI_API_KEY',
    env_vars: [],
    oauth_command: '',
    docs_url: '',
    is_configured: true,
    is_saved: true,
    is_reachable: true,
    cached_models: ['gpt-5'],
    visible_models: [],
    is_disconnected: false,
    supports_fast_mode: false,
    public_access: false,
    ...over,
  }
}

/**
 * The registry before its fetch answers (the fetch never does), built from
 * the cached provider list alone.
 */
function placeholderRegistry(providers: Provider[], hasAnyConfigured = true) {
  globalThis.fetch = pendingFetch
  const queryClient = noRetryClient()
  queryClient.setQueryData(queryKeys.settings.providers(), { has_any_configured: hasAnyConfigured, providers } satisfies ProvidersListBody)
  return renderHook(() => useRegistryQuery(), { wrapper: queryWrapper(queryClient) }).result
}

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('useUpdateAgentSettingsMutation', () => {
  it('shows the saved model at once instead of waiting for the refetch', async () => {
    const saved = { model: 'openai:gpt-5', thinking_level: 'high' }
    globalThis.fetch = mock(async (_input: unknown, init: unknown) =>
      (init as RequestInit | undefined)?.method === 'PUT'
        ? jsonResponse(saved)
        // Refetches never answer, so only the save response can update the cache.
        : new Promise<Response>(() => {}),
    ) as typeof fetch
    const queryClient = noRetryClient({ defaultOptions: { mutations: { retry: false } } })
    queryClient.setQueryData(queryKeys.agentSettings(), { model: 'openai:gpt-4.1', thinking_level: null })

    const { result } = renderHook(() => useUpdateAgentSettingsMutation(), { wrapper: queryWrapper(queryClient) })
    await act(async () => { await result.current.mutateAsync({ model: 'openai:gpt-5', thinking_level: 'high' }) })

    expect(queryClient.getQueryData(queryKeys.agentSettings())).toEqual(saved)
  })
})

describe('useRegistryQuery', () => {
  it('keeps the agent registry as app-lifetime metadata', () => {
    globalThis.fetch = mock(async () => jsonResponse({ tools: [], skills: [], providers: [], models: [] })) as typeof fetch
    const queryClient = noRetryClient()

    renderHook(() => useRegistryQuery(), { wrapper: queryWrapper(queryClient) })

    const query = queryClient.getQueryCache().find({ queryKey: queryKeys.agentFiles.registry() })
    const options = query?.options as {
      staleTime?: unknown
      gcTime?: unknown
      refetchOnWindowFocus?: unknown
      refetchOnReconnect?: unknown
    }
    expect(options.staleTime).toBe(Infinity)
    expect(options.gcTime).toBe(Infinity)
    expect(options.refetchOnWindowFocus).toBe(false)
    expect(options.refetchOnReconnect).toBe(false)
  })

  it('hydrates placeholder models from cached provider visibility state', async () => {
    const result = placeholderRegistry([
      provider({
        id: 'claude',
        label: 'Claude OAuth',
        description: 'Claude',
        kind: 'oauth',
        env_var: '',
        cached_models: ['claude-sonnet-4-6', 'claude-haiku-4-5'],
        visible_models: ['claude-sonnet-4-6'],
      }),
    ])

    expect(result.current.data?.models.map((model) => model.id)).toEqual([
      'claude:claude-sonnet-4-6',
    ])
  })

  it('placeholder model inherits fast_mode=true from a provider that supports it', async () => {
    const result = placeholderRegistry([provider({ supports_fast_mode: true })])

    const model = result.current.data?.models.find((m) => m.id === 'openai:gpt-5')
    expect(model?.fast_mode).toBe(true)
  })

  it('placeholder model inherits fast_mode=false from a provider that does not support it', async () => {
    const result = placeholderRegistry([
      provider({ id: 'local', label: 'Local', description: 'OpenAI-compatible local server', kind: 'local', env_var: '', cached_models: ['llama3'] }),
    ])

    const model = result.current.data?.models.find((m) => m.id === 'local:llama3')
    expect(model?.fast_mode).toBe(false)
  })

  it('placeholder registry drops stale visible models no longer in the cached list', async () => {
    const result = placeholderRegistry([
      provider({
        cached_models: ['gpt-5', 'gpt-4o'],
        // gpt-4-turbo was selected as visible but the provider no longer
        // lists it — it must not whitelist the two remaining models away.
        visible_models: ['gpt-4-turbo'],
      }),
    ])

    expect(result.current.data?.models.map((model) => model.id)).toEqual([
      'openai:gpt-4o',
      'openai:gpt-5',
    ])
  })

  it('placeholder registry omits cached models of a provider that is not connected', async () => {
    const result = placeholderRegistry([provider({ is_configured: false, is_reachable: false })], false)

    expect(result.current.data?.models).toEqual([])
  })

  it('placeholder registry omits cached models of a disconnected provider', async () => {
    const result = placeholderRegistry([provider({ is_disconnected: true })])

    expect(result.current.data?.models).toEqual([])
  })
})
