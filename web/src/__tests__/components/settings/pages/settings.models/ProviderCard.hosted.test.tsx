import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'

import type { CloudStatus } from '@/api/cloud'
import type { ProvidersListBody } from '@/api/client'
import { providerInfo } from '@/__tests__/helpers/settings/provider-card'
import { testQueryClient, renderWithQuery } from '@/__tests__/helpers/settings/query'
import { ProviderCard } from '@/components/settings/pages/settings.models/ProviderCard'
import { watchHostedAccount } from '@/queries/hosted-account'
import { queryKeys } from '@/queries/keys'

/** A promise settled from outside, for a read the test holds in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const realFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

const hosted = (overrides = {}) => providerInfo({ id: 'agentd', label: 'Hosted fixture', kind: 'account', hosted_account: 'scope-a', hosted_notice_accepted: true, cached_models: ['model-of-a'], visible_models: [], ...overrides })
const connected = (fingerprint: string) => ({ state: 'connected', fingerprint, signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 }) as CloudStatus

/**
 * Hosted-model answers by path. The card's own first read of the models answers
 * at once; a later `POST …/models` (the Test button) waits until `release`.
 */
function endpoint() {
  const gate = deferred<void>()
  const asked: string[] = []
  const bodies: unknown[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = url.replace(/^.*\/api/, '')
    asked.push(`${init?.method ?? 'GET'} ${path}`)
    if (path.endsWith('/models')) bodies.push(JSON.parse(String(init?.body ?? '{}')))
    if (path.endsWith('/models')) {
      const first = asked.filter((call) => call.endsWith('/models')).length === 1
      if (!first) await gate.promise
      return new Response(JSON.stringify({ provider: 'agentd', models: [first ? 'model-of-first-read' : 'model-of-late-read'], source: 'provider', state: 'ready' }), { status: 200 })
    }
    return new Response(JSON.stringify({ providers: [], has_any_configured: false }), { status: 200 })
  }) as typeof fetch
  return { release: () => gate.resolve(), asked, bodies }
}

/** The card as Settings draws it: from the providers list in the cache, which a new read replaces (here: never answers). */
function Live() {
  const { data } = useQuery<ProvidersListBody>({ queryKey: queryKeys.settings.providers(), queryFn: () => new Promise(() => {}), staleTime: Infinity })
  const provider = data?.providers[0]
  return provider ? <ProviderCard provider={provider} defaultExpanded /> : null
}

/** A client that watches the account, signed in as device-a with the hosted model's list cached. */
function seeded() {
  const client = testQueryClient()
  watchHostedAccount(client)
  client.setQueryData<ProvidersListBody>(queryKeys.settings.providers(), { providers: [hosted()], has_any_configured: true })
  client.setQueryData(queryKeys.cloud.status(), connected('device-a'))
  return client
}

describe('ProviderCard — the hosted model across accounts', () => {
  it("names the account in the Test it sends, as in the first read", async () => {
    const api = endpoint()
    const client = seeded()
    renderWithQuery(<Live />, client)
    await waitFor(() => expect(client.getQueryData(queryKeys.settings.hostedModels('scope-a'))).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(api.bodies).toHaveLength(2))
    expect(api.bodies.map((body) => (body as { credential_id?: string }).credential_id)).toEqual(['scope-a', 'scope-a'])
    api.release()
  })

  it("does not take a Test that finishes after sign-out into any cache, nor show it", async () => {
    const api = endpoint()
    const client = seeded()
    renderWithQuery(<Live />, client)
    await waitFor(() => expect(client.getQueryData(queryKeys.settings.hostedModels('scope-a'))).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(api.asked.filter((call) => call.endsWith('/models'))).toHaveLength(2))
    client.setQueryData(queryKeys.cloud.status(), { state: 'guest', notice: null })
    api.release()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(client.getQueryData(queryKeys.settings.providerModels('agentd'))).toBeUndefined()
    expect(client.getQueryData(queryKeys.settings.hostedModels('scope-a'))).toBeUndefined()
    expect(client.getQueryData<ProvidersListBody>(queryKeys.settings.providers())?.providers[0].cached_models).toEqual([])
    expect(screen.queryByText(/model-of-late-read/)).toBeNull()
  })

  it("shows the last account's models nowhere once the status says another account", async () => {
    const client = seeded()
    renderWithQuery(<Live />, client)
    client.setQueryData(queryKeys.cloud.status(), connected('device-b'))
    expect(client.getQueryData(queryKeys.settings.providerModels('agentd'))).toBeUndefined()
    expect(client.getQueryData<ProvidersListBody>(queryKeys.settings.providers())?.providers[0]).toMatchObject({ cached_models: [], hosted_account: null })
  })

  it('writes a Test that is still the same account into the account-scoped result only', async () => {
    const api = endpoint()
    const client = seeded()
    renderWithQuery(<Live />, client)
    await waitFor(() => expect(client.getQueryData(queryKeys.settings.hostedModels('scope-a'))).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(api.asked.filter((call) => call.endsWith('/models'))).toHaveLength(2))
    api.release()
    await waitFor(() => expect(client.getQueryData<{ models: string[] }>(queryKeys.settings.hostedModels('scope-a'))?.models).toEqual(['model-of-late-read']))
    expect(client.getQueryData(queryKeys.settings.providerModels('agentd'))).toBeUndefined()
  })

  // An account given access after the card opened said "no access" until it was
  // opened again: refreshing its usage now asks the endpoint for access too.
  it("asks again whether the account has access when its usage is refreshed", async () => {
    const api = endpoint()
    const client = seeded()
    renderWithQuery(<Live />, client)
    await waitFor(() => expect(client.getQueryData(queryKeys.settings.hostedModels('scope-a'))).toBeDefined())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh usage for Hosted fixture' }))
    await waitFor(() => expect(api.asked.filter((call) => call.endsWith('/models'))).toHaveLength(2))
    api.release()
  })
})
