/**
 * HostedModelOption: the free hosted model on the model setup card.
 *
 * It runs online with the OpenAgentd account this computer is signed in to:
 * no key. The backend lists it only while it is on. Signing in happens on
 * the card, whose place the setup steps take while they run (`AccountSetup`,
 * the same ones as Settings → Account devices), and ends with the model
 * chosen. A window on another computer opens Settings instead: its account
 * is that computer's.
 *
 * Signed in, the endpoint is asked what this account may use
 * (`useHostedModelsQuery`):
 *
 * - models listed: the one **Use free model** makes the default; done by
 *   itself after a sign-in started here;
 * - no access: says so, with the waitlist and **Check again**;
 * - anything else (not answering, no models, an answer that cannot be read):
 *   says the account is ready and offers **Retry**, never a denial.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { configureDefaultModel, type ProviderInfo } from '@/api/client'
import { ApiValidationError } from '@/api/client/_shared'
import { AccountSetup } from '@/components/account/AccountSetup'
import { COMPUTER_ROLES } from '@/components/account/RolesChoice'
import { setupStep } from '@/components/account/setup-step'
import { noticeCopy } from '@/components/settings/pages/remote-copy'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { useAppStatusWithNames } from '@/lib/account-computers'
import { usePlatform } from '@/hooks/use-platform'
import { isBuiltInServer } from '@/lib/app-backend'
import { isDesktopShell } from '@/lib/desktop-shell'
import { inlineFailure } from '@/lib/inline-failure'
import { isMobileApp } from '@/lib/mobile-app'
import { openExternalUrl } from '@/lib/open-external'
import {
  useCloudCancelMutation,
  useCloudConfirmRecovery,
  useCloudLoginMutation,
  useCloudPickNumber,
  useCloudRecover,
  useCloudStatusQuery,
} from '@/queries/cloud'
import { useHostedModelsQuery } from '@/queries/hosted-model'

const WAITLIST_URL = 'https://openagentd.dev/beta/'
const LINE = 'mt-0.5 text-xs text-(--color-text-muted)'

interface HostedModelOptionProps {
  provider: ProviderInfo
  /** Making it the default model (a fresh install); an agent that already names it needs nothing more. */
  fillsDefault: boolean
  /** Another request on the card is running. */
  disabled: boolean
  /** The choice is saved: read the providers again, which replaces this card. */
  onChosen: () => Promise<unknown>
  /** Settings → Account devices. */
  onOpenAccount: () => void
  /** The rest of the card around this offer; not drawn while the sign-in steps are up. */
  children: (offer: ReactNode) => ReactNode
}

export function HostedModelOption({ provider, fillsDefault, disabled, onChosen, onOpenAccount, children }: HostedModelOptionProps) {
  const app = useAppStatusWithNames()
  const platform = usePlatform()
  const signedIn = provider.is_configured
  const offered = !provider.is_disconnected
  // The account calls reach this computer's own server; only then is it the one this card asks.
  const signsInHere = !isMobileApp(platform) && (!isDesktopShell() || isBuiltInServer(app))
  const statusQ = useCloudStatusQuery(offered && !signedIn && signsInHere)
  const login = useCloudLoginMutation()
  const cancel = useCloudCancelMutation()
  const recover = useCloudRecover()
  const confirmRecovery = useCloudConfirmRecovery()
  const pickNumber = useCloudPickNumber()
  /** The person signed in on this card, so the model is chosen without another press. */
  const [started, setStarted] = useState(false)

  if (!offered) return children(null)

  const status = signedIn ? undefined : statusQ.data
  const step = status ? setupStep(status) : null
  if (status && step && step.kind !== 'signed_out') {
    return (
      <AccountSetup
        status={status}
        step={step}
        thisOne="this computer"
        intro={{ title: null, body: '' }}
        busy={[login, cancel, recover, pickNumber].some((m) => m.isPending)}
        autoOpen={isDesktopShell()}
        openFirst={started}
        onSignIn={() => login.mutate(COMPUTER_ROLES)}
        onCancel={() => {
          setStarted(false)
          cancel.mutate()
        }}
        onUseRecoveryCode={() => {
          setStarted(false)
          cancel.mutate()
          onOpenAccount()
        }}
        onRecover={(code) => recover.mutate({ code, roles: COMPUTER_ROLES })}
        confirmRecovery={confirmRecovery}
        onPickNumber={(n) => pickNumber.mutate(n)}
      />
    )
  }

  if (signedIn) {
    return children(<Access provider={provider} fillsDefault={fillsDefault} choose={started} disabled={disabled} onChosen={onChosen} />)
  }

  const signIn = () => {
    // Not a plain guest (an account being closed, say): its own page explains.
    if (!signsInHere || (status && status.state !== 'guest')) return onOpenAccount()
    setStarted(true)
    login.mutate(COMPUTER_ROLES, {
      onError: (error) => {
        // Another computer's server: Settings says where its account is changed.
        if (error instanceof ApiValidationError && error.status === 403) onOpenAccount()
      },
    })
  }
  const notice = started && status?.state === 'guest' && status.notice ? noticeCopy(status.notice, status.retry_after) : null
  const failed = login.error && !(login.error instanceof ApiValidationError && login.error.status === 403)
  // Signed in just now: the providers list is on its way.
  if (status?.state === 'connected') {
    return children(<Offer><p role="status" className={LINE}>Checking access…</p></Offer>)
  }
  return children(
    <Offer free>
      {notice ? (
        <p role="status" className={LINE}><strong className="text-(--color-text)">{notice.title}</strong> {notice.body}</p>
      ) : (
        <p className={LINE}>No API key or card. Needs an invited account.</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button size="sm" variant="primary" onClick={signIn} pending={login.isPending} disabled={disabled || login.isPending}>
          Sign in with Google
        </Button>
        <span className="min-w-0 flex-1 basis-48 text-meta text-(--color-text-muted)">
          Opens your browser. OpenAgentd reads only your email address from Google.
        </span>
      </div>
      {failed && <p role="alert" className="mt-1.5 text-xs text-(--color-error)">Couldn&apos;t sign in. Check your connection, then try again.</p>}
    </Offer>,
  )
}

/** What the signed-in account may use. */
function Access({ provider, fillsDefault, choose, disabled, onChosen }: Pick<HostedModelOptionProps, 'provider' | 'fillsDefault' | 'disabled' | 'onChosen'> & {
  /** Choose the model as soon as it is listed. */
  choose: boolean
}) {
  const models = useHostedModelsQuery(provider)
  const [using, setUsing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const use = async () => {
    setUsing(true)
    setFailure(null)
    try {
      if (fillsDefault) await configureDefaultModel({ provider: provider.id })
      await onChosen()
    } catch (err) {
      setFailure(inlineFailure(err, "Couldn't use the free model. Try again, or pick another model.").sentence)
    } finally {
      setUsing(false)
    }
  }
  const listed = models.data?.state === 'ready' && models.data.models.length > 0
  const chosen = useRef(false)
  useEffect(() => {
    if (!choose || !listed || chosen.current) return
    chosen.current = true
    void use()
  })

  if (models.isPending) return <Offer><p role="status" className={LINE}>Checking access…</p></Offer>
  if (listed) {
    return (
      <Offer free>
        <p className={LINE}>No API key needed.</p>
        <div className="mt-2">
          <Button size="sm" variant="primary" onClick={() => { void use() }} pending={using} disabled={disabled || using}>
            Use free model
          </Button>
        </div>
        {failure && <p role="alert" className="mt-1.5 text-xs text-(--color-error)">{failure}</p>}
      </Offer>
    )
  }
  const again = (label: string) => (
    <Button size="sm" onClick={() => { void models.refetch() }} pending={models.isFetching} disabled={disabled}>{label}</Button>
  )
  if (models.data?.state === 'unavailable') {
    return (
      <Offer title="You're signed in. Free access isn't open for this account yet">
        <p role="status" className={LINE}>Join the waitlist with the same email. Until then, use any model below.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="primary" onClick={() => { void openExternalUrl(WAITLIST_URL) }}>Join the waitlist</Button>
          {again('Check again')}
        </div>
      </Offer>
    )
  }
  return (
    <Offer title="You're signed in">
      <p role="status" className={LINE}>Couldn&apos;t reach the free model. Your account is ready.</p>
      <div className="mt-2">{again('Retry')}</div>
    </Offer>
  )
}

function Offer({ title = 'OpenAgentd free model', free = false, children }: { title?: string; free?: boolean; children: ReactNode }) {
  return (
    <div data-testid="hosted-model-option" className="mt-3 rounded-control bg-(--bg-page) p-2.5">
      <div className="flex items-center gap-2">
        <h3 className="text-xs font-semibold text-(--color-text)">{title}</h3>
        {free && <Chip tone="success">Free beta</Chip>}
      </div>
      {children}
    </div>
  )
}
