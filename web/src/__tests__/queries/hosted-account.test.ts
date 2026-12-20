import { describe, expect, it } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'

import type { CloudStatus } from '@/api/cloud'
import type { ProviderInfo, ProvidersListBody } from '@/api/client'
import type { RegistryResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { watchHostedAccount } from '@/queries/hosted-account'
import { activeBlock, holdBlock } from '@/queries/providerUsageCache'
import { ProviderUsageError } from '@/lib/provider-usage'

/** A promise settled from outside, for a read the test holds in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const connected = (fingerprint: string): CloudStatus => ({ state: 'connected', fingerprint, signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 }) as CloudStatus
const guest: CloudStatus = { state: 'guest', notice: null }

const provider = (id: string, overrides: Partial<ProviderInfo> = {}) =>
  ({ id, label: id, kind: 'api_key', is_configured: true, is_saved: true, is_disconnected: false, cached_models: ['other-model'], visible_models: [], model_costs: {}, ...overrides }) as ProviderInfo

const hostedEntry = () => provider('agentd', { kind: 'account', cached_models: ['model-of-a'], visible_models: ['model-of-a'], hosted_account: 'scope-a', hosted_notice_accepted: true })

/** A client that watches the account, with one account's hosted-model data held in every place the web keeps it. */
function held() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  watchHostedAccount(client)
  client.setQueryData<ProvidersListBody>(queryKeys.settings.providers(), { providers: [provider('anthropic'), hostedEntry()], has_any_configured: true })
  client.setQueryData(queryKeys.cloud.status(), connected('device-a'))
  const keys = [queryKeys.settings.hostedModels('scope-a'), queryKeys.settings.providerModels('agentd'), queryKeys.settings.providerUsage('agentd', 'scope-a')]
  for (const key of keys) client.setQueryData(key, { held: 'for account a' })
  return { client, keys }
}

const listed = (client: QueryClient) => client.getQueryData<ProvidersListBody>(queryKeys.settings.providers())!.providers

describe('watchHostedAccount', () => {
  it('leaves everything alone while the account is the one it first saw', () => {
    const { client, keys } = held()
    client.setQueryData(queryKeys.cloud.status(), connected('device-a'))
    expect(keys.map((key) => client.getQueryData(key) !== undefined)).toEqual([true, true, true])
    expect(listed(client)[1].cached_models).toEqual(['model-of-a'])
  })

  it.each<[string, CloudStatus]>([
    ['a sign-out', guest],
    ['another account', connected('device-b')],
    ['a computer that left the account', { state: 'unavailable', fingerprint: 'device-a' } as CloudStatus],
  ])('shows no hosted-model data at once after %s, and has the list read again', (_, next) => {
    const { client, keys } = held()
    client.setQueryData(queryKeys.cloud.status(), next)
    // Nothing held for the account is readable, with no component mounted and no new list yet.
    expect(keys.map((key) => client.getQueryData(key))).toEqual([undefined, undefined, undefined])
    const [other, hosted] = listed(client)
    expect(hosted).toMatchObject({ is_configured: false, is_saved: false, cached_models: [], visible_models: [], model_costs: {}, hosted_account: null })
    expect(other.cached_models).toEqual(['other-model'])
    expect(client.getQueryState(queryKeys.settings.providers())?.isInvalidated).toBe(true)
  })

  it("drops a providers list still on its way that was asked for the last account", async () => {
    const { client } = held()
    const late = deferred<ProvidersListBody>()
    const reading = client.fetchQuery({ queryKey: queryKeys.settings.providers(), queryFn: () => late.promise, staleTime: 0 }).catch(() => 'cancelled')
    client.setQueryData(queryKeys.cloud.status(), guest)
    late.resolve({ providers: [hostedEntry()], has_any_configured: true })
    await reading
    expect(listed(client).find((p) => p.id === 'agentd')?.cached_models).toEqual([])
    await new Promise((resolve) => setTimeout(resolve))
    // Cancelled, not failed: a page opened next shows the held list, not "Couldn't load".
    expect(client.getQueryState(queryKeys.settings.providers())).toMatchObject({ status: 'success', error: null, fetchStatus: 'idle' })
  })

  it('drops the very first providers list when it was asked for the last account, with no list held yet', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    watchHostedAccount(client)
    client.setQueryData(queryKeys.cloud.status(), connected('device-a'))
    const late = deferred<ProvidersListBody>()
    const reading = client.fetchQuery({ queryKey: queryKeys.settings.providers(), queryFn: () => late.promise, staleTime: 0 }).catch(() => 'cancelled')
    client.setQueryData(queryKeys.cloud.status(), guest)
    late.resolve({ providers: [hostedEntry()], has_any_configured: true })
    await reading
    expect(client.getQueryData(queryKeys.settings.providers())).toBeUndefined()
    expect(client.getQueryState(queryKeys.settings.providers())?.isInvalidated).toBe(true)
  })

  it('removes scoped hosted-model data on an account change even when no list names the provider', () => {
    const client = new QueryClient()
    watchHostedAccount(client)
    client.setQueryData(queryKeys.cloud.status(), connected('device-a'))
    client.setQueryData(queryKeys.settings.hostedModels('scope-a'), { held: 'for account a' })
    client.setQueryData(queryKeys.cloud.status(), guest)
    expect(client.getQueryData(queryKeys.settings.hostedModels('scope-a'))).toBeUndefined()
  })

  it("drops a hosted-model reading still on its way for the last account", async () => {
    const { client } = held()
    client.removeQueries({ queryKey: queryKeys.settings.hostedModels('scope-a') })
    const late = deferred<unknown>()
    const reading = client.fetchQuery({ queryKey: queryKeys.settings.hostedModels('scope-a'), queryFn: () => late.promise }).catch(() => 'dropped')
    client.setQueryData(queryKeys.cloud.status(), connected('device-b'))
    late.resolve({ models: ['model-of-a'], state: 'ready' })
    await reading
    expect(client.getQueryData(queryKeys.settings.hostedModels('scope-a'))).toBeUndefined()
  })

  it('does nothing for a server without the hosted model', () => {
    const client = new QueryClient()
    watchHostedAccount(client)
    client.setQueryData<ProvidersListBody>(queryKeys.settings.providers(), { providers: [provider('anthropic')], has_any_configured: true })
    client.setQueryData(queryKeys.cloud.status(), connected('device-a'))
    client.setQueryData(queryKeys.cloud.status(), guest)
    expect(listed(client)[0].cached_models).toEqual(['other-model'])
    expect(client.getQueryState(queryKeys.settings.providers())?.isInvalidated).toBe(false)
  })

  it("clears a sign-in block on the last account's usage, so the next account's reading is not held back", () => {
    const { client } = held()
    const key = queryKeys.settings.providerUsage('agentd', 'scope-a')
    holdBlock(client, key, new ProviderUsageError('credentials'))
    expect(activeBlock(client, key)).not.toBeNull()
    client.setQueryData(queryKeys.cloud.status(), guest)
    expect(activeBlock(client, key)).toBeNull()
  })

  const registryOf = (): RegistryResponse => ({
    tools: [{ name: 'shell' }],
    skills: [],
    providers: ['anthropic', 'agentd'],
    models: [
      { id: 'anthropic:other-model', provider: 'anthropic', model: 'other-model' },
      { id: 'agentd:model-of-a', provider: 'agentd', model: 'model-of-a' },
    ],
  } as unknown as RegistryResponse)

  it("takes the hosted model's models out of the held registry at once, and keeps the rest", () => {
    const { client } = held()
    client.setQueryData(queryKeys.agentFiles.registry(), registryOf())
    client.setQueryData(queryKeys.cloud.status(), connected('device-b'))
    const registry = client.getQueryData<RegistryResponse>(queryKeys.agentFiles.registry())!
    expect(registry.models.map((m) => m.id)).toEqual(['anthropic:other-model'])
    expect(registry.providers).toEqual(['anthropic', 'agentd'])
    expect(registry.tools).toEqual([{ name: 'shell' }])
    expect(client.getQueryState(queryKeys.agentFiles.registry())?.isInvalidated).toBe(true)
  })

  it('clears hosted models from the registry after the provider left the list', () => {
    const { client } = held()
    client.setQueryData(queryKeys.agentFiles.registry(), registryOf())
    client.setQueryData(queryKeys.cloud.status(), guest)
    client.setQueryData(queryKeys.cloud.status(), connected('device-b'))
    client.setQueryData(queryKeys.agentFiles.registry(), registryOf())
    client.setQueryData<ProvidersListBody>(queryKeys.settings.providers(), { providers: [provider('anthropic')], has_any_configured: true })
    client.setQueryData(queryKeys.cloud.status(), guest)
    expect(client.getQueryData<RegistryResponse>(queryKeys.agentFiles.registry())!.models.map((m) => m.id)).toEqual(['anthropic:other-model'])
  })

  it.each([false, true])('drops the last account’s registry models with no providers list (cached: %s)', async (cached) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    watchHostedAccount(client)
    client.setQueryData(queryKeys.cloud.status(), connected('device-a'))
    const key = queryKeys.agentFiles.registry()
    if (cached) client.setQueryData(key, registryOf())
    const late = deferred<RegistryResponse>()
    const reading = client.fetchQuery({ queryKey: key, queryFn: () => late.promise, staleTime: 0 }).catch(() => 'cancelled')
    const models = () => client.getQueryData<RegistryResponse>(key)?.models.map((model) => model.id)
    const remaining = cached ? ['anthropic:other-model'] : undefined

    client.setQueryData(queryKeys.cloud.status(), connected('device-b'))
    expect(models()).toEqual(remaining)
    late.resolve(registryOf())
    await reading
    expect(models()).toEqual(remaining)
  })

  it('drops a registry still on its way that was asked for the last account', async () => {
    const { client } = held()
    client.setQueryData(queryKeys.agentFiles.registry(), registryOf())
    const late = deferred<RegistryResponse>()
    const reading = client.fetchQuery({ queryKey: queryKeys.agentFiles.registry(), queryFn: () => late.promise, staleTime: 0 }).catch(() => 'cancelled')
    client.setQueryData(queryKeys.cloud.status(), guest)
    late.resolve(registryOf())
    await reading
    expect(client.getQueryData<RegistryResponse>(queryKeys.agentFiles.registry())!.models.map((m) => m.id)).toEqual(['anthropic:other-model'])
    await new Promise((resolve) => setTimeout(resolve))
    expect(client.getQueryState(queryKeys.agentFiles.registry())).toMatchObject({ status: 'success', error: null })
  })

  it("reads the model pickers' agents and registry again, with no card mounted", () => {
    const { client } = held()
    client.setQueryData(queryKeys.agents(), { held: 'for account a' })
    client.setQueryData(queryKeys.agentFiles.registry(), { held: 'for account a' })
    client.setQueryData(queryKeys.cloud.status(), connected('device-b'))
    expect(client.getQueryState(queryKeys.agents())?.isInvalidated).toBe(true)
    expect(client.getQueryState(queryKeys.agentFiles.registry())?.isInvalidated).toBe(true)
  })
})
