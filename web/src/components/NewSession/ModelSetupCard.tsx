/**
 * ModelSetupCard — connect a model without leaving the new-session screen.
 *
 * Shown while no message could run (see `lib/model-readiness.ts`). Three
 * ways in: **Use <provider>** for one that already works (a saved key, a key
 * exported in the environment, a reachable local server), sign in with a
 * subscription, or paste a key for one of the quick picks and **Connect**
 * (check → save; the server then gives agents with no model the provider's
 * suggested one). The sign-ins lead: someone with a ChatGPT or Copilot
 * subscription has no key. Every other one stays a click away in Settings →
 * Models.
 *
 * The card is the first thing a newcomer reads, so it says "model", never
 * "provider"; each group is named once instead of a tag on every tile.
 */
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'

import { configureDefaultModel, listProviderModels, saveProvider, type ProviderInfo, type ProviderModelsResponse } from '@/api/client'
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { Input } from '@/components/ui/input'
import { lazySurface } from '@/lib/lazy-surface'
import { openExternalUrl } from '@/lib/open-external'
import {
  detectedProviders,
  QUICK_PICK_LABELS,
  QUICK_PICK_PROVIDER_IDS,
  type DetectedProvider,
  type ModelReadiness,
} from '@/lib/model-readiness'
import { invalidateModelSetup } from '@/queries/model-setup'
import { cn } from '@/lib/utils'
import { inlineFailure } from '@/lib/inline-failure'
import { CHECKING, modelSetupMachine, pendingOf, SETUP_IDLE, setupError, type ModelSetupEvent } from './model-setup-state'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useSettingsStore } from '@/stores/useSettingsStore'

// Loaded only when the server has the hosted model.
const HostedModelOption = lazySurface(() => import('./HostedModelOption'), 'HostedModelOption')

// Opened only to sign in with a subscription.
const OAuthLoginDialog = lazySurface(
  () => import('@/components/settings/pages/settings.models/OAuthLoginDialog'),
  'OAuthLoginDialog',
)

function shortLabel(provider: ProviderInfo): string {
  return QUICK_PICK_LABELS[provider.id] ?? provider.label
}

function detectedText({ provider, source }: DetectedProvider): { title: string; detail: string } {
  const name = shortLabel(provider)
  if (source === 'local') return { title: `${name} is reachable`, detail: 'Models on your own server, no key needed' }
  if (source === 'env') {
    return provider.env_var
      ? { title: `Found ${provider.env_var}`, detail: `${name} key exported in your environment` }
      : { title: `Found ${name} credentials`, detail: 'Exported in your environment' }
  }
  return { title: `${name} is connected`, detail: 'Saved earlier on this machine' }
}

/**
 * The sentence for an empty model list. The server says which failure it
 * is (a refused key, a provider that could not be reached), and the card
 * says that one instead of blaming the key every time.
 */
function connectFailureSentence(label: string, listed: ProviderModelsResponse): string {
  if (listed.reason_kind === 'unreachable') return `Couldn't reach ${label}. Check your connection and try again.`
  const reason = listed.reason?.trim()
  if (listed.reason_kind !== 'key_rejected' && reason) return `Couldn't connect to ${label}. ${reason}`
  return `${label} did not accept this key. Check it and try again.`
}

export function ModelSetupCard({
  readiness,
  providers,
  onOpenProviders,
}: {
  readiness: Extract<ModelReadiness, { status: 'needs-model' | 'needs-provider' }>
  providers: readonly ProviderInfo[]
  onOpenProviders: () => void
}) {
  const queryClient = useQueryClient()
  const needsProvider = readiness.status === 'needs-provider' ? readiness.provider : null
  const currentModel = readiness.status === 'needs-provider' ? readiness.model : null
  const [selectedId, setSelectedId] = useState<string | null>(needsProvider?.kind === 'api_key' ? needsProvider.id : null)
  const [apiKey, setApiKey] = useState('')
  const [oauthProvider, setOauthProvider] = useState<ProviderInfo | null>(null)
  // One request at a time and what the last one said (model-setup-state).
  // A ref, so a second press in the same frame finds the first running;
  // ``setup`` mirrors it for drawing.
  const modelSetup = useRef(SETUP_IDLE)
  const [setup, setSetup] = useState(SETUP_IDLE)
  const move = (event: ModelSetupEvent) => {
    modelSetup.current = modelSetupMachine.transition(modelSetup.current, event)
    setSetup(modelSetup.current)
  }
  /** Starts a request unless one runs; false when it did not start. */
  const begin = (event: Extract<ModelSetupEvent, { type: 'use' | 'connect' | 'check' }>): boolean => {
    if (!modelSetupMachine.can(modelSetup.current, event)) return false
    move(event)
    return true
  }
  const pending = pendingOf(setup)
  const error = setupError(setup)
  /** Check again found the model's app still not answering. */
  const stillOff = setup.stillOff

  // "Use" only fills agents that have no model, so it is offered only then.
  const detected = useMemo(() => (needsProvider ? [] : detectedProviders(providers)), [needsProvider, providers])
  const picks = useMemo(
    () => QUICK_PICK_PROVIDER_IDS
      .map((id) => providers.find((provider) => provider.id === id))
      .filter((provider): provider is ProviderInfo => provider !== undefined && !provider.is_disconnected),
    [providers],
  )
  const selected = providers.find((provider) => provider.id === selectedId) ?? null
  const localRunning = detected.some((item) => item.source === 'local')

  // Before the refetch that replaces this card: the next card follows it and
  // names the model, so no toast (it would sit over that card's title).
  const announce = () => useGettingStartedStore.getState().offerAfterSetup()

  const handleUse = async (provider: ProviderInfo) => {
    if (!begin({ type: 'use', providerId: provider.id })) return
    try {
      await configureDefaultModel({ provider: provider.id })
      await invalidateModelSetup(queryClient)
      announce()
      move({ type: 'done' })
    } catch (err) {
      move({ type: 'failed', error: inlineFailure(err, `Couldn't use ${shortLabel(provider)}. Try again, or pick another model.`) })
    }
  }

  // The hosted model, when the server has it on: its own offer, which also signs in.
  const hosted = providers.find((provider) => provider.kind === 'account')
  const openSettings = useSettingsStore((state) => state.openSettings)

  const handleConnect = async (event: FormEvent) => {
    event.preventDefault()
    const key = apiKey.trim()
    if (!selected || !key) return
    if (!begin({ type: 'connect', providerId: selected.id })) return
    try {
      const listed = await listProviderModels(selected.id, { api_key: key })
      if (listed.models.length === 0) {
        move({ type: 'failed', error: { sentence: connectFailureSentence(shortLabel(selected), listed), raw: null } })
        return
      }
      await saveProvider(selected.id, { api_key: key })
      setApiKey('')
      await invalidateModelSetup(queryClient)
      announce()
      move({ type: 'done' })
    } catch (err) {
      move({ type: 'failed', error: inlineFailure(err, `Couldn't connect ${shortLabel(selected)}. Check the key and try again.`) })
    }
  }

  // The providers list is not polled: without this the card only noticed a
  // started app on the next refetch (a return to the window, at the earliest).
  const handleCheck = async () => {
    if (!begin({ type: 'check' })) return
    try {
      await invalidateModelSetup(queryClient)
      // Still here: a running app would have replaced this card.
      move({ type: 'still_off' })
    } catch (err) {
      move({ type: 'failed', error: inlineFailure(err, "Couldn't check the models. Try again.") })
    }
  }

  const handlePick = (provider: ProviderInfo) => {
    if (modelSetupMachine.can(modelSetup.current, { type: 'pick' })) move({ type: 'pick' })
    if (provider.kind === 'oauth') {
      setOauthProvider(provider)
      return
    }
    setSelectedId((current) => (current === provider.id ? null : provider.id))
  }

  const title = needsProvider ? `Connect ${shortLabel(needsProvider)} to start` : 'Connect a model to start'
  const subtitle = needsProvider
    ? `Your agent uses ${currentModel ?? 'a model'}, but ${needsProvider.label} is not connected.`
    : detected.length > 0
      ? 'You can use one of these right away, or connect another.'
      : 'You can add more later.'
  const signIns = picks.filter((provider) => provider.kind === 'oauth')
  const keys = picks.filter((provider) => provider.kind !== 'oauth')
  const tile = (provider: ProviderInfo) => {
    const active = selectedId === provider.id
    return (
      <button
        key={provider.id}
        type="button"
        aria-pressed={provider.kind === 'oauth' ? undefined : active}
        onClick={() => handlePick(provider)}
        disabled={pending !== null}
        className={cn(
          'flex h-9 min-w-0 items-center rounded-control px-2.5 text-left text-xs transition-colors phone:h-auto phone:min-h-(--phone-control)',
          'disabled:opacity-50',
          active
            ? 'bg-(--color-fill-selected) text-(--color-text-on-selected)'
            : 'bg-(--bg-key) text-(--color-text) hover:bg-(--color-fill-key-hover)',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{shortLabel(provider)}</span>
      </button>
    )
  }
  /** One named group of tiles; one column under 360px, so a long name is not clipped. */
  const group = (label: string, items: ProviderInfo[]) => items.length > 0 && (
    <div className="mt-3">
      <p className="mb-1.5 text-meta text-(--color-text-muted)">{label}</p>
      <div className="grid grid-cols-1 gap-1.5 min-[360px]:grid-cols-2" role="group" aria-label={label}>
        {items.map(tile)}
      </div>
    </div>
  )

  const card = (offer: ReactNode) => (
    <section
      aria-label="Connect a model"
      data-testid="model-setup-card"
      className="w-full rounded-surface border border-(--color-border-subtle) bg-(--bg-card) p-3 text-left"
    >
      <h2 className="text-xs font-semibold text-(--color-text)">{title}</h2>
      <p className="mt-0.5 text-xs text-(--color-text-muted)">{subtitle}</p>

      {offer}

      {detected.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5" aria-label="Ready to use">
          {detected.map((item) => {
            const text = detectedText(item)
            return (
              <li
                key={item.provider.id}
                className="flex items-center gap-2.5 rounded-control bg-(--color-success-subtle) px-2.5 py-2"
              >
                {/* Green text (not the solid state hue) on the green wash: AA. */}
                <CheckCircle2 size={14} className="shrink-0 text-(--accent-green-text)" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-(--accent-green-text) [overflow-wrap:anywhere]">{text.title}</p>
                  <p className="text-meta text-(--color-text-2)">{text.detail}</p>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  pending={pending === item.provider.id}
                  disabled={pending !== null}
                  onClick={() => { void handleUse(item.provider) }}
                >
                  {`Use ${shortLabel(item.provider)}`}
                </Button>
              </li>
            )
          })}
        </ul>
      )}

      {!needsProvider && group('Sign in with a subscription you have', signIns)}
      {!needsProvider && group(signIns.length > 0 ? 'Or paste an API key' : 'Paste an API key', keys)}

      {selected && selected.kind === 'api_key' && (
        <form onSubmit={(event) => { void handleConnect(event) }} className="mt-2 rounded-control bg-(--bg-page) p-2.5">
          <label htmlFor="model-setup-key" className="mb-1 block text-xs text-(--color-text)">
            {selected.credentials[0]?.label ?? `${shortLabel(selected)} API key`}
          </label>
          <div className="flex gap-1.5">
            <Input
              id="model-setup-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={selected.credentials[0]?.placeholder || 'Paste your key'}
              aria-invalid={error !== null || undefined}
              aria-describedby={error ? 'model-setup-error' : 'model-setup-hint'}
              className="font-mono"
            />
            <Button type="submit" size="sm" variant="primary" pending={pending === selected.id} disabled={!apiKey.trim() || pending !== null}>
              Connect
            </Button>
          </div>
          <p id="model-setup-hint" className="mt-1.5 text-meta text-(--color-text-muted)">
            We check the key, save it on this machine and pick a model for you.
            {selected.docs_url && (
              <>
                {' '}
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  onClick={() => { void openExternalUrl(selected.docs_url) }}
                >
                  Get a key
                </Button>
              </>
            )}
          </p>
        </form>
      )}

      {needsProvider && needsProvider.kind === 'oauth' && (
        <div className="mt-3">
          <Button size="sm" variant="primary" onClick={() => setOauthProvider(needsProvider)}>
            Sign in to {shortLabel(needsProvider)}
          </Button>
        </div>
      )}
      {needsProvider && needsProvider.kind === 'local' && (
        <div className="mt-3">
          <p className="text-xs text-(--color-text-muted)">Start the server, then check again.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" pending={pending === CHECKING} disabled={pending !== null} onClick={() => { void handleCheck() }}>
              Check again
            </Button>
            {stillOff && <p role="status" className="text-xs text-(--color-text-muted)">Can't reach the server yet.</p>}
          </div>
        </div>
      )}

      {error && (
        <div className="mt-2">
          <p id="model-setup-error" role="alert" className="text-xs text-(--color-error)">
            {error.sentence}
          </p>
          <ErrorDetails of="the model setup" error={error.raw} />
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-meta text-(--color-text-muted)">
        <span>
          {needsProvider
            ? 'Or use a different model in Settings → Model providers.'
            : localRunning
              ? 'The rest are in Settings → Model providers.'
              : 'A model on a self-hosted server shows up here once its base URL is set.'}
        </span>
        <Button type="button" variant="link" size="xs" onClick={onOpenProviders}>
          More models
        </Button>
      </div>

      {oauthProvider && (
        <OAuthLoginDialog
          provider={oauthProvider}
          open
          onOpenChange={(open) => {
            if (!open) setOauthProvider(null)
          }}
        />
      )}
    </section>
  )
  if (!hosted || (needsProvider && needsProvider.id !== hosted.id)) return card(null)
  return (
    <HostedModelOption
      provider={hosted}
      fillsDefault={!needsProvider}
      disabled={pending !== null}
      onChosen={() => {
        announce()
        return invalidateModelSetup(queryClient)
      }}
      onOpenAccount={() => openSettings('account_devices')}
    >
      {card}
    </HostedModelOption>
  )
}
