/**
 * HostedAccountPanel — the hosted model's card body in Settings → Model
 * providers. It has no key: it runs online with the OpenAgentd account this
 * computer is signed in to, and the endpoint says which models that account
 * has and how much of its allowance is used (the usage block under this one).
 *
 * Signed out it offers the existing sign-in (Account devices). Signed in it is
 * on: the models are listed, or the panel says why there are none (no access,
 * no models, or a service that did not answer, with Retry).
 */
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import type { HostedModelsState, ProviderInfo } from '@/api/client'
import { TEXT } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { useHostedModelsQuery } from '@/queries/hosted-model'
import { invalidateModelSetup } from '@/queries/model-setup'
import { useSettingsStore } from '@/stores/useSettingsStore'

/** What each answer that is no list of models says, in its own words. */
const STATUS: Partial<Record<HostedModelsState, string>> = {
  unavailable: "This account doesn't have access to the hosted model.",
  empty: 'The hosted model lists no models for this account.',
  malformed: "The hosted model's service gave an answer this app can't read.",
  signed_out: 'Sign in to check access.',
}

export function HostedAccountPanel({ provider }: { provider: ProviderInfo }) {
  const queryClient = useQueryClient()
  const openSettings = useSettingsStore((s) => s.openSettings)
  const models = useHostedModelsQuery(provider)
  const ready = models.data?.state === 'ready'

  // The server forgets the models on a restart: read the lists again when it has none.
  useEffect(() => {
    if (ready && provider.cached_models.length === 0) void invalidateModelSetup(queryClient)
  }, [ready, provider.cached_models.length, queryClient])

  if (!provider.is_configured) {
    return (
      <div className="space-y-2 pt-1">
        <p className={TEXT.hint}>Needs an OpenAgentd account with access to the beta.</p>
        <Button type="button" size="sm" variant="primary" onClick={() => openSettings('account_devices')}>
          Sign in to check access
        </Button>
      </div>
    )
  }

  // Each answer in its own words: a service that cannot be read or reached is
  // not a refusal, and a provider hidden from the pickers is not asked at all.
  const unreachable = models.isError || models.data?.state === 'unreachable'
  let status: string | null = null
  if (models.isLoading) status = 'Checking access…'
  else if (unreachable) status = "Can't check access to the hosted model right now."
  else if (models.data?.state) status = STATUS[models.data.state] ?? null

  return (
    <div className="space-y-2 pt-1">
      {status && <p role="status" className={TEXT.hint}>{status}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {unreachable && (
          <Button type="button" size="sm" variant="secondary" pending={models.isFetching} onClick={() => { void models.refetch() }}>
            Retry
          </Button>
        )}
      </div>
    </div>
  )
}
