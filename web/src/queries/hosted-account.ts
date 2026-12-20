/**
 * The hosted model's data belongs to the OpenAgentd account this computer is
 * signed in to. The web client learns of a sign-in, a sign-out or another
 * account from the Cloud status in the query cache (every write to it, from a
 * mutation or a poll, mounted component or not). When that account changes,
 * everything held for the last one goes at once, without waiting for the
 * providers list to be read again:
 *
 * - the hosted model's entry in the cached providers list is blanked (signed
 *   out, no models, no scope), and the list is read again;
 * - its models, its cached model list and its usage readings (with any block
 *   on them) are removed, its models are taken out of the held agents'
 *   registry (the rest stays), and the registry is read again;
 * - a providers list (even the first, with none held yet), registry or reading
 *   still on its way, asked for the last account, is dropped when it arrives.
 *
 * The account is the connected computer's fingerprint: a new sign-in makes new
 * device keys, so it differs for every sign-in. Anything else (guest, signing
 * in, closing, unavailable) is no account.
 */
import type { QueryClient } from '@tanstack/react-query'

import type { CloudStatus } from '@/api/cloud'
import type { ProvidersListBody } from '@/api/client'
import type { RegistryResponse } from '@/api/types'
import { queryKeys } from './keys'
import { forgetProviderUsage } from './providerUsageCache'

export function accountOf(status: CloudStatus | undefined): string | null {
  return status?.state === 'connected' ? status.fingerprint : null
}

/** The account each client last saw a Cloud status for. */
const seen = new WeakMap<QueryClient, string | null>()
/** Built-in provider ID. Its model IDs come only from the endpoint. */
const hostedId = 'agentd'

/** Starts watching `client`; the returned function stops. */
export function watchHostedAccount(client: QueryClient): () => void {
  return client.getQueryCache().subscribe((event) => {
    const key = event.query.queryKey
    if (event.type !== 'updated' || key[0] !== 'cloud' || key[1] !== 'status') return
    const data = event.query.state.data as CloudStatus | undefined
    if (!data) return
    const account = accountOf(data)
    const before = seen.has(client) ? seen.get(client) : account
    seen.set(client, account)
    if (before !== account) forgetHostedAccount(client)
  })
}

function forgetHostedAccount(client: QueryClient): void {
  const listKey = queryKeys.settings.providers()
  const registryKey = queryKeys.agentFiles.registry()
  const list = client.getQueryState<ProvidersListBody>(listKey)
  const registry = client.getQueryState<RegistryResponse>(registryKey)
  const hosted = list?.data?.providers.some((provider) => provider.id === hostedId)
  const listed = registry?.data?.models?.some((model) => model.provider === hostedId)
  // The providers list and the registry can each load before the other.
  const pending = [list, registry].some((state) => state && state.fetchStatus !== 'idle')
  client.removeQueries({ queryKey: ['settings', 'hosted-models'] })
  if (!hosted && !listed && !pending) return
  for (const key of [listKey, registryKey]) cancelRead(client, key)
  if (hosted) {
    client.setQueryData<ProvidersListBody>(listKey, (current) =>
      current && {
        ...current,
        providers: current.providers.map((provider) =>
          provider.id === hostedId
            ? { ...provider, is_configured: false, is_saved: false, is_reachable: null, cached_models: [], visible_models: [], model_costs: {}, hosted_account: null }
            : provider,
        ),
      },
    )
  }
  client.removeQueries({ queryKey: queryKeys.settings.providerModels(hostedId) })
  forgetProviderUsage(client, hostedId)
  // The pickers list the registry's models: until it is read again, only the others.
  if (listed) {
    client.setQueryData<RegistryResponse>(registryKey, (current) => current?.models && { ...current, models: current.models.filter((model) => model.provider !== hostedId) })
  }
  void client.invalidateQueries({ queryKey: listKey })
  void client.invalidateQueries({ queryKey: queryKeys.agents() })
  void client.invalidateQueries({ queryKey: registryKey })
}

/**
 * Drops a read on its way for `key` without reverting: what was held before
 * it began is the last account's. A cancelled read leaves the query in error,
 * which a page opened next would show as a failed load in place of the data
 * held, so the held data is put back as a success once the read has ended.
 */
function cancelRead(client: QueryClient, key: readonly unknown[]): void {
  void client.cancelQueries({ queryKey: key }, { revert: false }).then(() => {
    const state = client.getQueryState(key)
    if (state?.status === 'error' && state.data !== undefined) client.setQueryData(key, state.data)
  })
}
