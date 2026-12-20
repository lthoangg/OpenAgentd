/**
 * HostedModelOption — the hosted model on the model setup card, for an account
 * that may use it.
 *
 * The hosted model runs online with the OpenAgentd account this computer is
 * signed in to: no key. The backend lists it only while it is on. What is
 * offered follows what the endpoint says for this account:
 *
 * - signed out: says it needs an account; **Sign in to check access** opens
 *   the existing sign-in (Settings → Account devices);
 * - signed in: the endpoint is asked (`useHostedModelsQuery`). Models listed:
 *   the offer, with what it sends where, before **Use hosted model**. No models,
 *   no access or an answer that cannot be read: nothing is shown, since no
 *   model is known to exist. The service not answering: **Retry**, never a
 *   denial.
 *
 * Choosing it records that the person read the notice (the backend offers
 * and builds nothing before).
 */
import { useState } from 'react'

import { configureDefaultModel, type ProviderInfo } from '@/api/client'
import { setHostedNotice } from '@/api/client/hosted'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { inlineFailure } from '@/lib/inline-failure'
import { useHostedModelsQuery } from '@/queries/hosted-model'

export const HOSTED_NOTICE = 'No API key needed. It runs online and receives your prompts, and any files or tool output in a request.'

export function HostedModelOption({
  provider,
  fillsDefault,
  disabled,
  onChosen,
  onSignIn,
}: {
  provider: ProviderInfo
  /** Making it the default model too (a fresh install), not only recording the notice (an agent already names it). */
  fillsDefault: boolean
  /** Another request on the card is running. */
  disabled: boolean
  /** The choice is saved: read the providers again, which replaces this card. */
  onChosen: () => Promise<unknown>
  onSignIn: () => void
}) {
  const signedIn = provider.is_configured
  const models = useHostedModelsQuery(provider)
  const [using, setUsing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const use = async () => {
    setUsing(true)
    setFailure(null)
    try {
      await setHostedNotice(provider.id, true)
      if (fillsDefault) await configureDefaultModel({ provider: provider.id })
      await onChosen()
    } catch (err) {
      setFailure(inlineFailure(err, "Couldn't use the hosted model. Try again, or pick another model.").sentence)
    } finally {
      setUsing(false)
    }
  }
  if (provider.is_disconnected) return null

  let body
  let offered = false
  if (!signedIn) {
    body = (
      <>
        <p className="mt-0.5 text-xs text-(--color-text-muted)">Needs an OpenAgentd account with access to the beta.</p>
        <div className="mt-2">
          <Button size="sm" variant="primary" onClick={onSignIn} disabled={disabled}>
            Sign in to check access
          </Button>
        </div>
      </>
    )
  } else if (models.isPending) {
    body = <p role="status" className="mt-0.5 text-xs text-(--color-text-muted)">Checking access…</p>
  } else if (models.isError || models.data?.state === 'unreachable') {
    body = (
      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p role="status" className="min-w-0 flex-1 basis-48 text-xs text-(--color-text-muted)">Can't check access to the hosted model right now.</p>
        <Button size="sm" variant="secondary" onClick={() => { void models.refetch() }} pending={models.isFetching} disabled={disabled}>
          Retry
        </Button>
      </div>
    )
  } else if (models.data?.state === 'ready' && models.data.models.length > 0) {
    offered = true
    body = (
      <>
        <p className="mt-0.5 text-xs text-(--color-text-muted)">{HOSTED_NOTICE}</p>
        <div className="mt-2">
          <Button size="sm" variant="primary" onClick={() => { void use() }} pending={using} disabled={disabled || using}>
            Use hosted model
          </Button>
        </div>
        {failure && <p role="alert" className="mt-1.5 text-xs text-(--color-error)">{failure}</p>}
      </>
    )
  } else {
    return null
  }

  return (
    <div data-testid="hosted-model-option" className="mt-3 rounded-control bg-(--bg-page) p-2.5">
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-semibold text-(--color-text)">Hosted model</h3>
        {offered && <Chip tone="success">Free</Chip>}
      </div>
      {body}
    </div>
  )
}
