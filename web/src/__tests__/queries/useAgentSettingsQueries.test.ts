import { afterEach, describe, expect, it, mock } from 'bun:test'
import React from 'react'
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { queryKeys, useRegistryQuery, useUpdateAgentMutation } from '@/queries'
import type { ProvidersListBody } from '@/api/client'

function createWrapper(queryClient: QueryClient) {
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children)
}

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('useUpdateAgentMutation', () => {
  it('shows the saved file at once instead of waiting for the refetch', async () => {
    const saved = { name: 'helper', path: '/cfg/agents/helper.md', content: '---\nname: helper\n---\nnew' }
    globalThis.fetch = mock(async (_input: unknown, init: unknown) =>
      (init as RequestInit | undefined)?.method === 'PUT'
        ? new Response(JSON.stringify(saved), { status: 200, headers: { 'Content-Type': 'application/json' } })
        // Refetches never answer, so only the save response can update the cache.
        : new Promise<Response>(() => {}),
    ) as typeof fetch
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    queryClient.setQueryData(queryKeys.agentFiles.detail('helper'), { ...saved, content: 'old' })

    const { result } = renderHook(() => useUpdateAgentMutation('helper'), { wrapper: createWrapper(queryClient) })
    await act(async () => { await result.current.mutateAsync({ content: saved.content }) })

    expect(queryClient.getQueryData(queryKeys.agentFiles.detail('helper'))).toEqual(saved)
  })
})

describe('useRegistryQuery', () => {
  it('keeps the agent registry as app-lifetime metadata', () => {
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ tools: [], skills: [], providers: [], models: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as typeof fetch
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    })

    renderHook(() => useRegistryQuery(), { wrapper: createWrapper(queryClient) })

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
    globalThis.fetch = mock(async () =>
      new Promise<Response>(() => {
        // Intentionally unresolved: assert placeholder data before registry fetch completes.
      })
    ) as typeof fetch

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    })
    const providers: ProvidersListBody = {
      has_any_configured: true,
      providers: [
        {
          id: 'claude',
          label: 'Claude OAuth',
          description: 'Claude',
          kind: 'oauth',
          credentials: [],
          saved_credentials: {},
          env_var: '',
          env_vars: [],
          oauth_command: '',
          docs_url: '',
          is_configured: true,
          is_saved: true,
          is_reachable: true,
          cached_models: ['claude-sonnet-4-6', 'claude-haiku-4-5'],
          visible_models: ['claude-sonnet-4-6'],
          is_disconnected: false,
          supports_fast_mode: false,
          public_access: false,
        },
      ],
    }
    queryClient.setQueryData(queryKeys.settings.providers(), providers)

    const { result } = renderHook(() => useRegistryQuery(), {
      wrapper: createWrapper(queryClient),
    })

    expect(result.current.data?.models.map((model) => model.id)).toEqual([
      'claude:claude-sonnet-4-6',
    ])
  })

  it('placeholder model inherits fast_mode=true from a provider that supports it', async () => {
    globalThis.fetch = mock(async () =>
      new Promise<Response>(() => {
        // Intentionally unresolved: assert placeholder data before registry fetch completes.
      })
    ) as typeof fetch

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const providers: ProvidersListBody = {
      has_any_configured: true,
      providers: [
        {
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
          supports_fast_mode: true,
          public_access: false,
        },
      ],
    }
    queryClient.setQueryData(queryKeys.settings.providers(), providers)

    const { result } = renderHook(() => useRegistryQuery(), {
      wrapper: createWrapper(queryClient),
    })

    const model = result.current.data?.models.find((m) => m.id === 'openai:gpt-5')
    expect(model?.fast_mode).toBe(true)
  })

  it('placeholder model inherits fast_mode=false from a provider that does not support it', async () => {
    globalThis.fetch = mock(async () =>
      new Promise<Response>(() => {})
    ) as typeof fetch

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const providers: ProvidersListBody = {
      has_any_configured: true,
      providers: [
        {
          id: 'local',
          label: 'Local',
          description: 'OpenAI-compatible local server',
          kind: 'local',
          credentials: [],
          saved_credentials: {},
          env_var: '',
          env_vars: [],
          oauth_command: '',
          docs_url: '',
          is_configured: true,
          is_saved: true,
          is_reachable: true,
          cached_models: ['llama3'],
          visible_models: [],
          is_disconnected: false,
          supports_fast_mode: false,
          public_access: false,
        },
      ],
    }
    queryClient.setQueryData(queryKeys.settings.providers(), providers)

    const { result } = renderHook(() => useRegistryQuery(), {
      wrapper: createWrapper(queryClient),
    })

    const model = result.current.data?.models.find((m) => m.id === 'local:llama3')
    expect(model?.fast_mode).toBe(false)
  })

  it('placeholder registry drops stale visible models no longer in the cached list', async () => {
    globalThis.fetch = mock(async () =>
      new Promise<Response>(() => {
        // Intentionally unresolved: assert placeholder data before registry fetch completes.
      })
    ) as typeof fetch

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const providers: ProvidersListBody = {
      has_any_configured: true,
      providers: [
        {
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
          cached_models: ['gpt-5', 'gpt-4o'],
          // gpt-4-turbo was selected as visible but the provider no longer
          // lists it — it must not whitelist the two remaining models away.
          visible_models: ['gpt-4-turbo'],
          is_disconnected: false,
          supports_fast_mode: false,
          public_access: false,
        },
      ],
    }
    queryClient.setQueryData(queryKeys.settings.providers(), providers)

    const { result } = renderHook(() => useRegistryQuery(), {
      wrapper: createWrapper(queryClient),
    })

    expect(result.current.data?.models.map((model) => model.id)).toEqual([
      'openai:gpt-4o',
      'openai:gpt-5',
    ])
  })

  it('placeholder registry omits cached models of a provider that is not connected', async () => {
    globalThis.fetch = mock(async () =>
      new Promise<Response>(() => {
        // Intentionally unresolved: assert placeholder data before registry fetch completes.
      })
    ) as typeof fetch

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const providers: ProvidersListBody = {
      has_any_configured: false,
      providers: [
        {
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
          is_configured: false,
          is_saved: true,
          is_reachable: false,
          cached_models: ['gpt-5'],
          visible_models: [],
          is_disconnected: false,
          supports_fast_mode: false,
          public_access: false,
        },
      ],
    }
    queryClient.setQueryData(queryKeys.settings.providers(), providers)

    const { result } = renderHook(() => useRegistryQuery(), {
      wrapper: createWrapper(queryClient),
    })

    expect(result.current.data?.models).toEqual([])
  })

  it('placeholder registry omits cached models of a disconnected provider', async () => {
    globalThis.fetch = mock(async () =>
      new Promise<Response>(() => {
        // Intentionally unresolved: assert placeholder data before registry fetch completes.
      })
    ) as typeof fetch

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const providers: ProvidersListBody = {
      has_any_configured: true,
      providers: [
        {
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
          is_disconnected: true,
          supports_fast_mode: false,
          public_access: false,
        },
      ],
    }
    queryClient.setQueryData(queryKeys.settings.providers(), providers)

    const { result } = renderHook(() => useRegistryQuery(), {
      wrapper: createWrapper(queryClient),
    })

    expect(result.current.data?.models).toEqual([])
  })
})
