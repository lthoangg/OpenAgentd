/**
 * HostedAccountPanel — the hosted model's card body in Settings → Model
 * providers. It has no key: it runs online with the OpenAgentd account this
 * computer is signed in to, and the endpoint says which models that account
 * has and how much of its allowance is used (the usage block under this one).
 *
 * Three states, in the words of `NewSession/HostedModelOption`: signed out
 * (sign-in is the existing one, in Account devices), signed in and not yet
 * chosen (the notice, and **Use hosted model**), and in use (**Stop using**).
 */
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import type { HostedModelsState, ProviderInfo } from '@/api/client'
import { setHostedNotice } from '@/api/client/hosted'
import { HOSTED_NOTICE } from '@/components/NewSession/HostedModelOption'
import { TEXT } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { failureToast } from '@/lib/failure-toast'
import { useHostedModelsQuery } from '@/queries/hosted-model'
import { invalidateModelSetup } from '@/queries/model-setup'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useToastStore } from '@/stores/useToastStore'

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
  const push = useToastStore((s) => s.push)
  const accepted = Boolean(provider.hosted_notice_accepted)
  const models = useHostedModelsQuery(provider)
  const ready = models.data?.state === 'ready'

  // The server lists models only for the pickers once the notice is accepted,
  // and forgets them on a restart: read again when it has none.
  useEffect(() => {
    if (accepted && ready && provider.cached_models.length === 0) void invalidateModelSetup(queryClient)
  }, [accepted, ready, provider.cached_models.length, queryClient])

  const choose = async (next: boolean) => {
    try {
      await setHostedNotice(provider.id, next)
      await invalidateModelSetup(queryClient)
    } catch (err) {
      push(failureToast(next ? "Couldn't use the hosted model" : "Couldn't stop using the hosted model", err))
    }
  }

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
      <p className={TEXT.hint}>{HOSTED_NOTICE}</p>
      {status && <p role="status" className={TEXT.hint}>{status}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {unreachable && (
          <Button type="button" size="sm" variant="secondary" pending={models.isFetching} onClick={() => { void models.refetch() }}>
            Retry
          </Button>
        )}
        {ready && !accepted && (
          <Button type="button" size="sm" variant="primary" onClick={() => { void choose(true) }}>
            Use hosted model
          </Button>
        )}
        {accepted && (
          <Button type="button" size="sm" variant="quiet" onClick={() => { void choose(false) }}>
            Stop using
          </Button>
        )}
      </div>
    </div>
  )
}
