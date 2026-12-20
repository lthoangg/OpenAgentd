/**
 * The hosted model's offer: what its endpoint lists for the signed-in account.
 * Asked at the endpoint each time the offer is shown, never kept past it
 * (`gcTime: 0`) and keyed by the account's scope, so another account, or a
 * sign-out, is never shown a catalog read for the previous one. When the
 * account changes, `queries/hosted-account` drops what is held.
 */
import { useQuery, type QueryClient } from '@tanstack/react-query'

import { listProviderModels, type ProviderInfo } from '@/api/client'
import { queryKeys } from './keys'

function hostedModels(provider: ProviderInfo) {
  const account = provider.is_configured && !provider.is_disconnected ? (provider.hosted_account ?? null) : null
  return {
    queryKey: queryKeys.settings.hostedModels(account ?? ''),
    queryFn: () => listProviderModels(provider.id, { credential_id: account ?? undefined }),
    enabled: account !== null,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  }
}

export function useHostedModelsQuery(provider: ProviderInfo) {
  return useQuery(hostedModels(provider))
}

/**
 * Asks the endpoint again, now: an operator may have given or taken the
 * account's access since the card opened. Not an invalidation: the provider
 * card reads the same key without fetching, and a refetch may run its reader.
 */
export function recheckHostedModels(client: QueryClient, provider: ProviderInfo): void {
  const options = hostedModels(provider)
  if (options.enabled) void client.fetchQuery(options).catch(() => {})
}
