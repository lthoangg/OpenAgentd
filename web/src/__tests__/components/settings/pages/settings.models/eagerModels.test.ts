import { afterEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'

import type { ProviderInfo } from '@/api/client'
import { eagerlyWarmProviderModels } from '@/components/settings/pages/settings.models/eagerModels'
import { queryKeys } from '@/queries/keys'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

const provider = (id: string, overrides: Partial<ProviderInfo> = {}) =>
  ({ id, label: id, kind: 'api_key', is_configured: true, is_saved: true, is_disconnected: false, cached_models: [], visible_models: [], ...overrides }) as ProviderInfo

describe('eagerlyWarmProviderModels', () => {
  it("never asks the hosted model's endpoint on the generic path, before or after its notice", async () => {
    const asked = mock(async () => new Response(JSON.stringify({ provider: 'hosted-fixture', models: ['model-of-a'], source: 'provider', state: 'ready' })))
    globalThis.fetch = asked as unknown as typeof fetch
    const client = new QueryClient()
    const providers = [
      provider('hosted-fixture', { kind: 'account', hosted_account: 'scope-a', hosted_notice_accepted: false }),
      provider('hosted-accepted', { kind: 'account', hosted_account: 'scope-a', hosted_notice_accepted: true }),
    ]
    await eagerlyWarmProviderModels(providers, client)
    expect(asked).not.toHaveBeenCalled()
    for (const p of providers) expect(client.getQueryData(queryKeys.settings.providerModels(p.id))).toBeUndefined()
  })

  it('still warms the others', async () => {
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ provider: 'anthropic', models: ['m'], source: 'provider' }))) as unknown as typeof fetch
    const client = new QueryClient()
    await eagerlyWarmProviderModels([provider('anthropic'), provider('hosted-fixture', { kind: 'account' })], client)
    expect(client.getQueryData(queryKeys.settings.providerModels('anthropic'))).toBeDefined()
  })
})
