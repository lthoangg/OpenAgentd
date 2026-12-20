/**
 * The hosted model's check in its provider card. Its models are the signed-in
 * account's, so a result is stored under the account it was asked for
 * (`hostedModels(scope)`), never in the generic per-provider result or the
 * cached providers list, and is dropped when the account has changed since.
 */
import type { QueryClient } from '@tanstack/react-query'

import type { ProviderModelsResponse, ProviderInfo, ProvidersListBody } from '@/api/client'
import { queryKeys } from '@/queries'
import { recheckHostedModels } from '@/queries/hosted-model'

/** What a check of the credentials found; Test and the form's one button both ask for one. */
export type CheckResult = { ok: true; count: number } | { ok: false; title: string; message: string }

/** The account a provider card's models belong to; null for every other provider. */
export function hostedScopeOf(provider: ProviderInfo): string | null {
  return provider.kind === 'account' ? (provider.hosted_account ?? '') : null
}

/** Where a card's explicitly listed models are kept. */
export function modelsKeyOf(provider: ProviderInfo, scope: string | null) {
  return scope === null ? queryKeys.settings.providerModels(provider.id) : queryKeys.settings.hostedModels(scope)
}

/** Keeps a hosted model check's answer for the account that was asked, and says how it went. */
export function recordHostedCheck(queryClient: QueryClient, provider: ProviderInfo, scope: string, listed: ProviderModelsResponse): CheckResult {
  const now = queryClient.getQueryData<ProvidersListBody>(queryKeys.settings.providers())?.providers.find((item) => item.id === provider.id)
  if ((now?.hosted_account ?? '') !== scope) {
    return { ok: false, title: "Couldn't test", message: 'The account changed while testing. Test again.' }
  }
  queryClient.setQueryData(queryKeys.settings.hostedModels(scope), listed)
  void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providers() })
  return listed.state === 'ready' && listed.models.length > 0
    ? { ok: true, count: listed.models.length }
    : { ok: false, title: 'Unreachable', message: listed.reason?.trim() || `${provider.label} did not answer.` }
}

/**
 * The card's usage Refresh, for the hosted model: an operator may have given
 * or taken the account's access since the card opened, so it asks for that
 * too, and the list is read again (the card moves in or out of Connected).
 */
export function recheckHostedAccess(queryClient: QueryClient, provider: ProviderInfo): void {
  recheckHostedModels(queryClient, provider)
  void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providers() })
}
