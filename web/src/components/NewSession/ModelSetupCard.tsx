/**
 * ModelSetupCard: connect a model without leaving the new-session screen.
 *
 * Shown while no message could run (see `lib/model-readiness.ts`). One list:
 * what already works on this computer first (a saved key, a local server, a
 * key exported in the environment), then the subscription sign-ins, then the
 * free model, then pasting a key (check, save; the server then gives agents
 * with no model the provider's suggested one). Only the first row's button is
 * dark. Every other provider stays a click away in Settings → Models.
 *
 * The card is the first thing a newcomer reads, so it says "model", never
 * "provider".
 */
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'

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
import { inlineFailure } from '@/lib/inline-failure'
import { CHECKING, modelSetupMachine, pendingOf, SETUP_IDLE, setupError, type ModelSetupEvent } from './model-setup-state'
import { SetupCard, SetupRow } from './SetupCard'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useTaskCardStore } from '@/stores/useTaskCardStore'

// Loaded only when the server has the hosted model.
const HostedModelOption = lazySurface(() => import('./HostedModelOption'), 'HostedModelOption')

function shortLabel(provider: ProviderInfo): string {
  return QUICK_PICK_LABELS[provider.id] ?? provider.label
}

function detectedDetail({ provider, source }: DetectedProvider): string {
  if (source === 'local') {
    const count = provider.cached_models.length
    return count > 0 ? `${count} ${count === 1 ? 'model' : 'models'} on your own server` : 'On your own server'
  }
  if (source === 'env') return provider.env_var ? `Key found in ${provider.env_var}` : 'Found in your environment'
  return 'Connected earlier'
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
      useTaskCardStore.getState().startSignIn({ provider })
      return
    }
    setSelectedId((current) => (current === provider.id ? null : provider.id))
  }

  const signIns = picks.filter((provider) => provider.kind === 'oauth')
  const keys = picks.filter((provider) => provider.kind !== 'oauth')
  const hostedLeads = detected.length === 0 && hosted?.is_configured === true
  const signInsLead = detected.length === 0 && !hostedLeads

  const card = (offer: ReactNode) => (
    <SetupCard label="Connect a model" title={needsProvider ? `Connect ${shortLabel(needsProvider)} to start` : 'Connect a model to start'} data-testid="model-setup-card">
      {needsProvider
        ? (
          <>
            <p className="mt-1 text-xs text-(--color-text-muted)">
              {`Your agent uses ${currentModel ?? 'a model'}, but ${needsProvider.label} is not connected.`}
            </p>
            {offer && <ul className="mt-1">{offer}</ul>}
          </>
        )
        : (
          <>
            <ul className="mt-1 divide-y divide-(--color-border-subtle)">
              {detected.map((item, index) => (
                <SetupRow key={item.provider.id} title={shortLabel(item.provider)} detail={detectedDetail(item)}>
                  <Button
                    variant={index === 0 ? 'primary' : 'secondary'}
                    aria-label={`Use ${shortLabel(item.provider)}`}
                    pending={pending === item.provider.id}
                    disabled={pending !== null}
                    onClick={() => { void handleUse(item.provider) }}
                  >
                    Use
                  </Button>
                </SetupRow>
              ))}
              {hostedLeads && offer}
              {signIns.map((provider, index) => (
                <SetupRow key={provider.id} title={shortLabel(provider)} detail="Sign in with your subscription">
                  <Button
                    variant={signInsLead && index === 0 ? 'primary' : 'secondary'}
                    aria-label={`Sign in to ${shortLabel(provider)}`}
                    disabled={pending !== null}
                    onClick={() => handlePick(provider)}
                  >
                    Sign in
                  </Button>
                </SetupRow>
              ))}
              {!hostedLeads && offer}
            </ul>
            <div role="group" aria-label="Paste an API key" className="flex flex-wrap items-center gap-2 border-t border-(--color-border-subtle) pt-3">
              <span className="mr-2 text-sm text-(--color-text) phone:basis-full">Paste an API key</span>
              {keys.map((provider) => (
                <Button
                  key={provider.id}
                  aria-pressed={selectedId === provider.id}
                  className="aria-pressed:bg-(--color-fill-selected)! aria-pressed:text-(--color-text-on-selected)!"
                  disabled={pending !== null}
                  onClick={() => handlePick(provider)}
                >
                  {shortLabel(provider)}
                </Button>
              ))}
              <Button variant="quiet" aria-label="More models" onClick={onOpenProviders}>More</Button>
            </div>
          </>
        )}

      {selected && selected.kind === 'api_key' && (
        <form onSubmit={(event) => { void handleConnect(event) }} className="mt-3">
          <label htmlFor="model-setup-key" className="mb-1 block text-xs text-(--color-text)">
            {selected.credentials[0]?.label ?? `${shortLabel(selected)} API key`}
          </label>
          <div className="flex gap-2">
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
            <Button type="submit" variant="primary" pending={pending === selected.id} disabled={!apiKey.trim() || pending !== null}>
              Connect
            </Button>
          </div>
          <p id="model-setup-hint" className="mt-2 text-meta text-(--color-text-muted)">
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
          <Button variant="primary" onClick={() => useTaskCardStore.getState().startSignIn({ provider: needsProvider })}>
            Sign in to {shortLabel(needsProvider)}
          </Button>
        </div>
      )}
      {needsProvider && needsProvider.kind === 'local' && (
        <div className="mt-3">
          <p className="text-xs text-(--color-text-muted)">Start the server, then check again.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant="primary" pending={pending === CHECKING} disabled={pending !== null} onClick={() => { void handleCheck() }}>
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

      {needsProvider && (
        <Button variant="quiet" className="-mx-3 mt-2" onClick={onOpenProviders}>Use another model</Button>
      )}
    </SetupCard>
  )
  if (!hosted || (needsProvider && needsProvider.id !== hosted.id)) return card(null)
  return (
    <HostedModelOption
      provider={hosted}
      fillsDefault={!needsProvider}
      leads={hostedLeads || needsProvider !== null}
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
