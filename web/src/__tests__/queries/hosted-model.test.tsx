import { afterEach, describe, expect, it, mock } from 'bun:test'
import React from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { ProviderInfo } from '@/api/client'
import { useHostedModelsQuery } from '@/queries/hosted-model'

const realFetch = globalThis.fetch

const hosted = (overrides: Partial<ProviderInfo>) => ({ id: 'hosted-fixture', kind: 'account', is_configured: true, is_disconnected: false, hosted_account: 'scope-a', ...overrides }) as ProviderInfo

afterEach(() => {
  globalThis.fetch = realFetch
})

function setup(answer: () => unknown) {
  const asked = mock(async () => new Response(JSON.stringify(answer()), { status: 200 }))
  globalThis.fetch = asked as unknown as typeof fetch
  const client = new QueryClient()
  const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(QueryClientProvider, { client }, children)
  return { asked, client, wrapper }
}

describe('useHostedModelsQuery', () => {
  it("asks the endpoint for the signed-in account, and for the next account asks again, never showing the first's models", async () => {
    const { asked, wrapper } = setup(() => ({ provider: 'hosted-fixture', models: ['m1'], source: 'provider', state: 'ready' }))
    const { result, rerender } = renderHook(({ provider }) => useHostedModelsQuery(provider), { wrapper, initialProps: { provider: hosted({}) } })
    await waitFor(() => expect(result.current.data?.models).toEqual(['m1']))
    expect(asked).toHaveBeenCalledTimes(1)
    rerender({ provider: hosted({ hosted_account: 'scope-b' }) })
    expect(result.current.data).toBeUndefined()
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2))
  })

  it('names the account it asks for, so a server that is already signed in as another refuses it', async () => {
    const { asked, wrapper } = setup(() => ({ provider: 'hosted-fixture', models: ['m1'], source: 'provider', state: 'ready' }))
    const { result } = renderHook(() => useHostedModelsQuery(hosted({})), { wrapper })
    await waitFor(() => expect(result.current.data?.models).toEqual(['m1']))
    const init = (asked.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect(JSON.parse(init.body as string)).toEqual({ credential_id: 'scope-a' })
  })

  it('asks nothing while signed out or hidden', async () => {
    const { asked, wrapper } = setup(() => ({}))
    renderHook(() => useHostedModelsQuery(hosted({ is_configured: false, hosted_account: null })), { wrapper })
    renderHook(() => useHostedModelsQuery(hosted({ is_disconnected: true })), { wrapper })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(asked).not.toHaveBeenCalled()
  })
})
