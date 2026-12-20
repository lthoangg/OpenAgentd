import { failureToast } from '@/lib/failure-toast'
import { useMemo, useReducer, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { ProviderInfo, ProvidersListBody } from '@/api/client'
import { ChevronRight } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Field } from '@/components/ui/field'
import { InlineCode } from '@/components/ui/inline-code'
import { Input } from '@/components/ui/input'
import { TEXT } from '@/components/settings/tokens'
import { cn } from '@/lib/utils'
import { Chip, type ChipTone } from '@/components/ui/chip'
import { Collapsible } from '@/components/ui/collapsible'
import { DisclosureButton } from '@/components/ui/link-row'
import { queryKeys, useAddProviderCredentialMutation, useDisconnectOauthProviderMutation, useDisconnectProviderMutation, useProviderModelsMutation, useSaveProviderMutation, useSaveProviderModelSettingsMutation, useSaveProviderVisibleModelsMutation } from '@/queries'
import { openExternalUrl } from '@/lib/open-external'
import { useToastStore } from '@/stores/useToastStore'
import { DAEMON_BASE_URL, isConnectedProvider, providerKindLabel, supportsCredentialUsage, supportsMultipleCredentials, supportsUsage } from './providerUtils'
import { ProviderUsageBlock } from './ProfileUsage'
import { HostedAccountPanel } from './HostedAccountPanel'
import { hostedScopeOf, modelsKeyOf, recheckHostedAccess, recordHostedCheck, type CheckResult } from './hostedCheck'
import { ModelsPanel } from './ModelsPanel'
import { OAuthLoginDialog } from './OAuthLoginDialog'
import { CredentialList, ProviderSignInRow } from './CredentialList'
import { plural } from '@/lib/plural'
import { NOT_CHECKED, providerCheckStep, verifiedCloudOf, verifiedKeyOf } from './provider-check-state'
import { providerSaveMachine, SAVE_IDLE, savePhase, type ProviderSaveEvent } from './provider-save-state'
import { BaseUrlField, SaveFailure } from './ProviderFormParts'

/** Kind as a person reads it in the row's subline. */
/** The header of a phone's link row or page heading; ROW_PRESS is ``ui/link-row``'s wash. */
const HEADER = 'flex w-full min-w-0 min-h-14 items-center gap-2 px-3 py-2.5 text-left md:px-4'
const ROW_PRESS = 'transition-colors duration-(--motion-instant) pointer-fine:hover:bg-(--color-fill-hover) active:bg-(--bg-key)'

function kindSubline(kind: ProviderInfo['kind']): string {
  if (kind === 'oauth') return 'Sign-in'
  if (kind === 'local') return 'Self-hosted server'
  return providerKindLabel(kind)
}

/**
 * One provider as a row in the Providers list: name, what it is, and its
 * state; opening it shows keys, usage and models. The list owns which rows
 * are open (`expanded`, `onExpandedChange`); `defaultExpanded` is for a
 * standalone render. `modelMatches` is the page filter when it finds models
 * here: the subline counts them and opening the row filters its models.
 * A phone: `onOpen` makes the row a link to the provider's page, and `page`
 * is that page, its name pinned while the form scrolls under it.
 */
export function ProviderCard({ provider, defaultExpanded = true, expanded: expandedProp, onExpandedChange, modelMatches, onOpen, page = false }: {
  provider: ProviderInfo
  defaultExpanded?: boolean
  expanded?: boolean
  onExpandedChange?: (open: boolean) => void
  modelMatches?: { query: string; count: number }
  onOpen?: () => void
  page?: boolean
}) {
  const [expandedState, setExpandedState] = useState(defaultExpanded)
  const expanded = page || (!onOpen && (expandedProp ?? expandedState))
  const [apiKey, setApiKey] = useState('')
  const [keyLabel, setKeyLabel] = useState('')
  const daemonVar = DAEMON_BASE_URL[provider.id]?.var
  const [baseUrl, setBaseUrl] = useState(() => (daemonVar ? provider.saved_credentials?.[daemonVar] : '') ?? '')

  const [cloudValues, setCloudValues] = useState<Record<string, string>>({})
  // What the last check found (provider-check-state).
  const [providerCheck, sendCheck] = useReducer(providerCheckStep, NOT_CHECKED)
  const verifiedKey = verifiedKeyOf(providerCheck)
  const verifiedCloudSignature = verifiedCloudOf(providerCheck)
  const hasReachabilityFailure = providerCheck.kind === 'unreachable'
  // Where Connect (Save, once something is stored) is: it checks the key
  // first, then stores it (provider-save-state). A ref, so a second Save in
  // the same frame finds the first running; ``saveView`` mirrors it.
  const providerSave = useRef(SAVE_IDLE)
  const [saveView, setSaveView] = useState(SAVE_IDLE)
  const moveSave = (event: ProviderSaveEvent) => {
    providerSave.current = providerSaveMachine.transition(providerSave.current, event)
    setSaveView(providerSave.current)
  }
  const saveCheck = savePhase(saveView)
  /** A field of the credentials was edited: a failure and what was verified no longer stand. */
  const editedCredentials = () => {
    sendCheck({ type: 'forget' })
    moveSave({ type: 'edit' })
  }
  // `null`: closed. `{}`: connect or add an account. `{credentialId}`: reconnect it.
  const [oauthTarget, setOauthTarget] = useState<{ credentialId?: string; label?: string } | null>(null)
  const [modelsExpanded, setModelsExpanded] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const toggleExpanded = () => {
    const open = !expanded
    // Found by a model: open on those models.
    if (open && modelMatches && modelMatches.count > 0) {
      setModelSearch(modelMatches.query)
      setModelsExpanded(true)
    }
    setExpandedState(open)
    onExpandedChange?.(open)
  }
  const modelsMutation = useProviderModelsMutation()
  const saveMutation = useSaveProviderMutation()
  const addCredentialMutation = useAddProviderCredentialMutation()
  const saveVisibleModelsMutation = useSaveProviderVisibleModelsMutation()
  const saveModelSettingsMutation = useSaveProviderModelSettingsMutation()
  const disconnectMutation = useDisconnectProviderMutation()
  const disconnectOauthMutation = useDisconnectOauthProviderMutation()
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const push = useToastStore((s) => s.push)
  const queryClient = useQueryClient()

  const trimmedKey = apiKey.trim()
  const trimmedBaseUrl = baseUrl.trim()
  const storedBaseUrl = (daemonVar ? provider.saved_credentials?.[daemonVar]?.trim() : '') ?? ''
  // A stored base URL stays in force when the field is left untouched.
  const effectiveBaseUrl = trimmedBaseUrl || storedBaseUrl
  const primaryCredential = provider.credentials[0]
  // Several keys / accounts are managed as a list only for providers the
  // backend marks as multi-credential (poolable built-ins and plugins that
  // opt in); everything else keeps the single-credential form. Credentials
  // already stored for a provider without the capability are left untouched.
  const storedCredentials = provider.stored_credentials ?? []
  const multiCredential = supportsMultipleCredentials(provider)
  const hasCredentialList = multiCredential && (storedCredentials.length > 0 || Boolean(provider.env_pinned))
  const hasStoredKeys = multiCredential && provider.kind === 'api_key' && storedCredentials.length > 0
  const hasStoredAccounts = multiCredential && provider.kind === 'oauth' && storedCredentials.length > 0
  // OAuth usage lives in the profile rows. Per account when the backend reads
  // it that way; otherwise one explicit "Provider sign-in" row.
  const usageAvailable = supportsUsage(provider) && provider.is_configured
  const perAccountUsage = provider.kind === 'oauth' && hasCredentialList && supportsCredentialUsage(provider)
  const showSignInUsage = provider.kind === 'oauth' && usageAvailable && !perAccountUsage
  const cloudExtra = useMemo<Record<string, string>>(() => {
    // Only fields the user changed. The server merges a save into the stored
    // credential and treats an empty value as "clear this field", and it
    // never echoes secrets back: sending every field would turn an untouched
    // token into "" and wipe it. A blanked secret is not sent either;
    // removing credentials is its own action.
    const out: Record<string, string> = {}
    for (const credential of provider.credentials) {
      const typed = cloudValues[credential.name]
      if (typed === undefined) continue
      const value = typed.trim()
      const changed = credential.secret ? value.length > 0 : value !== (provider.saved_credentials[credential.name] ?? '').trim()
      if (changed) out[credential.name] = value
    }
    return out
  }, [cloudValues, provider.credentials, provider.saved_credentials])
  const cloudSignature = useMemo(() => JSON.stringify(cloudExtra), [cloudExtra])
  const hasCloudCandidate = Object.keys(cloudExtra).length > 0
  const hasCandidateKey = trimmedKey.length > 0
  // Credentials already stored on the daemon: listing models re-uses them
  // server-side, so a refresh must not require retyping a secret the UI
  // never echoes back. `is_saved` alone is enough — a stored key that
  // stopped working is exactly the case where a retry is wanted.
  const hasSavedCredentials = provider.is_saved || provider.is_configured
  const hasVerifiedKey = verifiedKey === trimmedKey && hasCandidateKey
  const hasVerifiedCloud = verifiedCloudSignature === cloudSignature && hasCloudCandidate
  // Save checks the credentials itself, so it only needs something to save.
  const isLocal = provider.kind === 'local'
  const canSave = provider.kind === 'cloud_creds' ? hasCloudCandidate : isLocal ? effectiveBaseUrl.length > 0 : hasCandidateKey

  const daemon = DAEMON_BASE_URL[provider.id]
  // The typed value when there is one; the server falls back to the stored
  // credential when nothing is sent.
  const extraForRequest = useMemo<Record<string, string> | undefined>(() => {
    if (!daemon || !trimmedBaseUrl) return undefined
    return { [daemon.var]: trimmedBaseUrl }
  }, [daemon, trimmedBaseUrl])

  // Reads what an explicit check put in the cache (here and in eagerModels), never
  // fetching; the hosted model's are the signed-in account's, under its scope.
  const hostedScope = hostedScopeOf(provider)
  const justListed = hostedScope === null ? modelsMutation.data : undefined
  const autoModelsQ = useQuery({
    queryKey: modelsKeyOf(provider, hostedScope),
    queryFn: async () => ({
      provider: provider.id,
      models: provider.cached_models,
      model_costs: provider.model_costs,
      source: 'provider' as const,
    }),
    enabled: false,
    staleTime: 60_000,
  })
  const models = useMemo<string[]>(() => {
    // Models listed by an explicit refresh in this session are known-good.
    if (justListed?.models) return justListed.models
    // Without a live connection there is nothing to show: a cached list from a
    // provider whose credentials stopped working would offer unusable models.
    if (!provider.is_configured) return []
    return autoModelsQ.data?.models ?? provider.cached_models ?? []
  }, [autoModelsQ.data?.models, justListed?.models, provider.cached_models, provider.is_configured])

  const modelCosts = useMemo(() => {
    return {
      ...(provider.model_costs ?? {}),
      ...(autoModelsQ.data?.model_costs ?? {}),
      ...(justListed?.model_costs ?? {}),
    }
  }, [autoModelsQ.data?.model_costs, justListed?.model_costs, provider.model_costs])

  /** Asks the provider for its models with the typed (or stored) credentials. */
  const runCheck = async (extraOverride?: Record<string, string>): Promise<CheckResult> => {
    const extra = provider.kind === 'cloud_creds' ? cloudExtra : (extraOverride ?? extraForRequest)
    try {
      const listed = await modelsMutation.mutateAsync({
        providerId: provider.id,
        apiKey: trimmedKey,
        extra,
        credentialId: hostedScope || undefined,
      })
      if (hostedScope !== null) return recordHostedCheck(queryClient, provider, hostedScope, listed)
      queryClient.setQueryData(modelsKeyOf(provider, hostedScope), listed)
      // Mirror the daemon's own cache write, which only happens when the
      // request carried no candidate credentials (see `list_provider_models`).
      // Without this the card keeps rendering `cached_models` from the last
      // providers fetch and a refresh looks like it did nothing.
      if (!hasCandidateKey && !extra) {
        queryClient.setQueryData<ProvidersListBody>(queryKeys.settings.providers(), (current) => {
          if (!current) return current
          return {
            ...current,
            providers: current.providers.map((item) =>
              item.id === provider.id
                ? { ...item, cached_models: listed.models, model_costs: listed.model_costs }
                : item,
            ),
          }
        })
      }
      const reachedProvider = listed.source === 'provider' && listed.models.length > 0
      if (reachedProvider) {
        sendCheck({ type: 'verified', key: trimmedKey, cloud: provider.kind === 'cloud_creds' ? cloudSignature : '' })
        setModelsExpanded(true)
        if (provider.is_configured) {
          // Only the provider-wide reading: each account's usage is its own row's.
          void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providerUsage(provider.id), exact: true })
        }
        return { ok: true, count: listed.models.length }
      }
      sendCheck({ type: 'unreachable' })
      // The provider's own reason when it could be asked and refused (a bad
      // key, a wrong address); the generic message only when it never answered.
      const reason = listed.reason?.trim()
      return {
        ok: false,
        title: 'Unreachable',
        message: reason ? `${provider.label}: ${reason}` : `${provider.label} did not answer. Check the key or the address.`,
      }
    } catch (err) {
      sendCheck({ type: 'unreachable' })
      return { ok: false, title: "Couldn't test", message: err instanceof Error ? err.message : String(err) }
    }
  }

  /** Test: check the credentials and say how it went. */
  const handleListModels = async () => {
    const result = await runCheck()
    if (result.ok) {
      push({ tone: 'success', title: 'Connection verified', description: `${result.count} models available.` })
    } else {
      push(failureToast(result.title, result.message))
    }
  }

  /**
   * Save: check the key first ("Checking…"), store it when it passes
   * ("Verified"), and show why inline when it does not, with Retry and Save
   * anyway (the daemon stores a key without checking it, so a provider that
   * cannot be reached right now never blocks saving).
   */
  const handleSaveChecked = async (options: { skipCheck?: boolean } = {}) => {
    const alreadyVerified = provider.kind === 'cloud_creds' ? hasVerifiedCloud : hasVerifiedKey
    if (!options.skipCheck && !alreadyVerified) {
      if (!providerSaveMachine.can(providerSave.current, { type: 'check' })) return
      moveSave({ type: 'check' })
      const result = await runCheck()
      if (!result.ok) {
        moveSave({ type: 'failed', message: result.message })
        return
      }
      moveSave({ type: 'passed' })
    } else {
      const event: ProviderSaveEvent = { type: 'save', verified: !options.skipCheck }
      if (!providerSaveMachine.can(providerSave.current, event)) return
      moveSave(event)
    }
    await handleSave()
    moveSave({ type: 'saved' })
  }

  const handleSave = async () => {
    try {
      // An untouched field keeps the stored base URL on the server; sending
      // it back would also be fine, but would echo the value through the client.
      const extraForSave =
        provider.kind === 'cloud_creds'
          ? cloudExtra
          : daemon !== undefined && trimmedBaseUrl
            ? { [daemon.var]: trimmedBaseUrl }
            : undefined
      if (hasStoredKeys) {
        await addCredentialMutation.mutateAsync({
          providerId: provider.id,
          label: keyLabel.trim() || undefined,
          apiKey: trimmedKey,
          extra: daemon !== undefined && trimmedBaseUrl ? { [daemon.var]: trimmedBaseUrl } : undefined,
        })
        setApiKey('')
        setKeyLabel('')
        sendCheck({ type: 'forget' })
        push({ tone: 'success', title: 'Key added', description: `${provider.label} tries it after your other keys.` })
        return
      }
      await saveMutation.mutateAsync({
        providerId: provider.id,
        body: { api_key: provider.kind === 'cloud_creds' ? '' : trimmedKey, extra: extraForSave },
      })
      setApiKey('')
      setCloudValues({})
      sendCheck({ type: 'forget' })
      push({ tone: 'success', title: hasSavedCredentials ? 'Saved' : 'Connected', description: provider.label })
    } catch (err) {
      push(failureToast(hasStoredKeys ? "Couldn't add key" : "Couldn't save", err))
    }
  }

  const handleSaveVisibleModels = async (models: string[]) => {
    try {
      await saveVisibleModelsMutation.mutateAsync({ providerId: provider.id, models })
    } catch (err) {
      push(failureToast("Couldn't save visible models", err))
    }
  }

  const handleResponsesApi = async (model: string, on: boolean) => {
    try {
      await saveModelSettingsMutation.mutateAsync({ providerId: provider.id, model, responsesApi: on })
    } catch (err) {
      push(failureToast("Couldn't save the model's API", err))
    }
  }

  const handleDisconnect = async (disconnected: boolean) => {
    try {
      await disconnectMutation.mutateAsync({ providerId: provider.id, disconnected })
      push({
        tone: 'success',
        title: disconnected ? 'Hidden from pickers' : 'Shown in pickers',
        description: provider.label,
      })
    } catch (err) {
      push(failureToast(disconnected ? "Couldn't hide from pickers" : "Couldn't show in pickers", err))
    }
  }

  const handleOauthDisconnect = async () => {
    try {
      await disconnectOauthMutation.mutateAsync({ providerId: provider.id })
      push({
        tone: 'success',
        title: 'Signed out',
        description: provider.label,
      })
    } catch (err) {
      push(failureToast("Couldn't sign out", err))
    }
  }

  const listing = modelsMutation.isPending || autoModelsQ.isFetching
  const isConnected = provider.kind === 'account' ? isConnectedProvider(provider) : provider.is_configured || (provider.kind === 'oauth' && provider.is_saved)
  const isConfiguredButUnreachable =
    hasReachabilityFailure || (provider.kind !== 'oauth' && (provider.is_reachable === false || (provider.is_saved && !provider.is_configured)))

  // Test checks what is already stored (and lists its models again), so it
  // shows once there is something to check. A new key has one button.
  const canTestStored = hasSavedCredentials || Boolean(provider.public_access) || (isLocal && effectiveBaseUrl.length > 0)
  const saving = saveMutation.isPending || addCredentialMutation.isPending
  const savingLabel = saveCheck.phase === 'checking' ? 'Checking…' : saveCheck.phase === 'verified' ? 'Verified' : hasSavedCredentials ? 'Save' : 'Connect'
  const saveBusy = saving || saveCheck.phase === 'checking' || saveCheck.phase === 'verified'
  const credentialCount = storedCredentials.length
  const modelCount = provider.is_configured ? (provider.cached_models?.length ?? 0) : 0
  const subline = [
    kindSubline(provider.kind),
    credentialCount > 0 ? plural(credentialCount, provider.kind === 'oauth' ? 'account' : 'key') : null,
    provider.env_pinned ? 'from environment' : null,
    modelMatches && modelMatches.count > 0
      ? `${plural(modelMatches.count, 'model')} ${modelMatches.count === 1 ? 'matches' : 'match'}`
      : modelCount > 0 ? plural(modelCount, 'model') : null,
  ].filter(Boolean).join(' · ')
  // One not set up says what to do (Connect), not what it is not; the
  // whole row is the button, so "Connect" is its label's last word, drawn
  // as a button, not a control inside one. A hidden one has no chip: its
  // group ("Hidden from pickers") says so.
  const yours = provider.is_configured || provider.is_saved
  const status: { label: string; tone: ChipTone; dot: boolean } | null = isConfiguredButUnreachable
    ? { label: 'Unreachable', tone: 'warning', dot: true }
    : isConnected && !provider.is_disconnected
      ? { label: 'Connected', tone: 'success', dot: true }
      : null
  const bodyId = `provider-${provider.id}-details`
  // A grid: the chip sits under the subline on phones, beside the text from md.
  const heading = (
    <span className="grid min-w-0 flex-1 grid-cols-1 items-center gap-x-3 gap-y-1 md:grid-cols-[minmax(0,1fr)_auto]">
      <span className="min-w-0">
        {/* One row-title size across Settings: the label and hint steps a link row uses. */}
        <span className={cn('block truncate', TEXT.label)}>{provider.label}</span>
        <span data-provider-subline="" className="block text-meta text-(--color-text-muted) md:truncate">{subline}</span>
      </span>
      <span className="justify-self-start">
        {status ? (
          <Chip tone={status.tone} dot={status.dot}>{status.label}</Chip>
        ) : expanded || yours ? null : (
          // Open, the form below has the real Connect; one is enough.
          <span data-provider-connect="" className={buttonVariants({ variant: 'secondary', size: 'xs', className: 'pointer-events-none' })}>Connect</span>
        )}
      </span>
    </span>
  )

  return (
    <div className="group" data-provider={provider.id}>
      {onOpen ? (
        <button type="button" data-focus-ring="inset" onClick={onOpen} className={cn(HEADER, ROW_PRESS)}>
          {heading}
          <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
        </button>
      ) : page ? (
        <div data-provider-heading="" className={cn(HEADER, 'sticky top-0 z-10 rounded-t-surface border-b border-(--color-border-subtle) bg-(--bg-card)')}>
          {heading}
        </div>
      ) : (
        <DisclosureButton open={expanded} controls={bodyId} onClick={toggleExpanded} className="min-h-14 items-center px-3 py-2.5 md:px-4">
          {heading}
        </DisclosureButton>
      )}

      <Collapsible open={expanded} id={bodyId}>
      <div className={cn('space-y-4 px-3 py-4 md:px-4', !page && 'border-t border-(--color-border-subtle)')}>

      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-60 text-xs text-(--color-text-muted) leading-relaxed">
          {provider.description}
          {provider.docs_url && (
            <>
              {' '}
              <button
                type="button"
                className="inline text-(--color-text) underline underline-offset-2 hover:text-(--color-accent)"
                onClick={() => void openExternalUrl(provider.docs_url)}
              >
                Docs<span aria-hidden="true"> ↗</span><span className="sr-only"> for {provider.label}</span>
              </button>
            </>
          )}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {canTestStored && (
            <Button type="button" size="sm" variant="quiet" onClick={handleListModels} pending={listing}>
              Test
            </Button>
          )}
          {(isConnected || isConfiguredButUnreachable) && (
            <Button
              type="button"
              size="sm"
              variant="quiet"
              onClick={() => void handleDisconnect(!provider.is_disconnected)}
              pending={disconnectMutation.isPending}
            >
              {provider.is_disconnected ? 'Show in pickers' : 'Hide from pickers'}
            </Button>
          )}
        </div>
      </div>

      {/* ── API-key controls ─────────────────────────────────────────── */}
      {provider.kind === 'api_key' && (
        <div className="space-y-2 pt-1">
          {hasCredentialList && <CredentialList provider={provider} />}
          {hasStoredKeys && (
            <p className={cn('pt-1', TEXT.label)}>Add another key</p>
          )}
          <div
            className={`grid grid-cols-2 gap-2 sm:items-center ${hasStoredKeys ? 'sm:grid-cols-[minmax(120px,0.5fr)_minmax(200px,1fr)_auto]' : 'sm:grid-cols-[minmax(220px,1fr)_auto]'}`}
          >
            {hasStoredKeys && (
              <label className="col-span-2 min-w-0 sm:col-span-1">
                <span className="sr-only">Name for the new key</span>
                <Input
                  value={keyLabel}
                  onChange={(event) => setKeyLabel(event.target.value)}
                  placeholder="Name (e.g. Work)"
                  autoComplete="off"
                  className="h-9 text-xs"
                />
              </label>
            )}
            <label className="col-span-2 min-w-0 sm:col-span-1">
              <span className="sr-only">{primaryCredential?.label || provider.env_var}</span>
              <Input
                type="password"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value)
                  editedCredentials()
                }}
                placeholder={
                  hasStoredKeys
                    ? 'Paste another API key'
                    : primaryCredential?.placeholder || (provider.is_configured ? 'Enter a new key to replace current key' : 'Paste API key')
                }
                autoComplete="off"
                className="h-9 font-mono text-xs"
              />
            </label>
            <Button
              type="button"
              size="sm"
              variant="primary"
              className="col-span-2 w-full sm:col-span-1 sm:w-auto"
              onClick={() => { void handleSaveChecked() }}
              disabled={!canSave || saveBusy}
              pending={saving || saveCheck.phase === 'checking'}
            >
              {savingLabel}
            </Button>
          </div>
          {saveCheck.phase === 'failed' && (
            <SaveFailure
              message={saveCheck.message}
              busy={saveBusy}
              onRetry={() => { void handleSaveChecked() }}
              onSaveAnyway={() => { void handleSaveChecked({ skipCheck: true }) }}
            />
          )}
          {daemon && (
            <BaseUrlField id={`${bodyId}-base-url`} value={baseUrl} onChange={setBaseUrl} placeholder={daemon.placeholder} />
          )}
          {hasCandidateKey && saveCheck.phase === 'idle' && (
            <p className={TEXT.hint}>
              The key is checked with {provider.label}, then saved.{hasStoredKeys ? ' It is tried after your other keys.' : ''}
            </p>
          )}
          {!hasCandidateKey && provider.public_access && !provider.is_configured && (
            <p className={TEXT.hint}>
              Free models are available without an API key. Add a key to use paid models.
            </p>
          )}
          {!hasCandidateKey && hasStoredKeys && storedCredentials.length === 1 && !provider.env_pinned && (
            <p className={TEXT.hint}>
              Add a second key to keep working when this one hits a rate limit or quota.
            </p>
          )}
          {!hasCandidateKey && provider.is_configured && !hasStoredKeys && !provider.env_pinned && (
            <p className={TEXT.hint}>
              Key saved. Type a new one above only if you want to replace it.
            </p>
          )}
        </div>
      )}

      {/* ── OAuth providers ──────────────────────────────────────────── */}
      {provider.kind === 'oauth' && (
        <div className="space-y-2 pt-1">
        {hasCredentialList && (
          <CredentialList
            provider={provider}
            onReconnect={(credentialId) =>
              setOauthTarget({ credentialId, label: storedCredentials.find((c) => c.id === credentialId)?.label })
            }
          />
        )}
        {showSignInUsage && (
          <ProviderSignInRow provider={provider} accountInUse={hasCredentialList} onReconnect={() => setOauthTarget({})} />
        )}
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          {hasStoredAccounts ? (
            <Button type="button" size="sm" className="w-full sm:w-auto" onClick={() => setOauthTarget({})}>
              Add account
            </Button>
          ) : hasSavedCredentials ? (
            <>
              <Button
                type="button"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => setOauthTarget({})}
              >
                Reconnect
              </Button>
              <Button
                type="button"
                size="sm"
                variant="quiet"
                className="w-full sm:w-auto text-(--color-error) hover:text-(--color-error)"
                onClick={() => setConfirmSignOut(true)}
                pending={disconnectOauthMutation.isPending}
              >
                Sign out…
              </Button>
              <ConfirmDialog
                open={confirmSignOut}
                onOpenChange={setConfirmSignOut}
                title={`Sign out of ${provider.label}?`}
                description={`OpenAgentd forgets this sign-in. ${provider.label} models stop working until you sign in again.`}
                confirmLabel="Sign out"
                onConfirm={handleOauthDisconnect}
              />
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              className="w-full sm:w-auto"
              onClick={() => setOauthTarget({})}
            >
              Connect
            </Button>
          )}
        </div>
        </div>
      )}

      {/* API-key, local and cloud providers keep one provider-wide usage block; it mounts only while the details are open. */}
      {provider.kind !== 'oauth' && usageAvailable && (
        <div className="space-y-2 pt-1">
          <ProviderUsageBlock providerId={provider.id} label={provider.label} credentialId={hostedScope ?? undefined} onRefresh={hostedScope === null ? undefined : () => recheckHostedAccess(queryClient, provider)} />
        </div>
      )}

      {/* ── Local server (Ollama, LM Studio, Unsloth Studio, …) — base URL required, key optional ── */}
      {isLocal && daemon && (
        <div className="space-y-2 pt-1">
          <BaseUrlField
            id={`${bodyId}-base-url`}
            value={baseUrl}
            // The address is not what a check verifies, as the key is: only a failure goes.
            onChange={(next) => { setBaseUrl(next); moveSave({ type: 'edit' }) }}
            placeholder={daemon.placeholder}
            required
            invalid={saveCheck.phase === 'failed' && !effectiveBaseUrl}
          />
          <Field label="API key (optional)" htmlFor={`${bodyId}-local-key`}>
            <Input
              id={`${bodyId}-local-key`}
              type="password"
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value)
                editedCredentials()
              }}
              placeholder="Leave blank if the server needs no key"
              autoComplete="off"
              className="h-9 font-mono text-xs"
            />
          </Field>
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => { void handleSaveChecked() }}
              disabled={saveBusy || !canSave}
              pending={saving || saveCheck.phase === 'checking'}
            >
              {savingLabel}
            </Button>
          </div>
          {saveCheck.phase === 'failed' && (
            <SaveFailure
              message={saveCheck.message}
              busy={saveBusy}
              onRetry={() => { void handleSaveChecked() }}
              onSaveAnyway={() => { void handleSaveChecked({ skipCheck: true }) }}
            />
          )}
          <p className={TEXT.hint}>
            The address of the server: <InlineCode>http://localhost:11434/v1</InlineCode> (Ollama), <InlineCode>http://localhost:1234/v1</InlineCode> (LM Studio) or <InlineCode>http://localhost:8888/v1</InlineCode> (Unsloth Studio).
          </p>
        </div>
      )}

      {/* ── Cloud credential providers (Bedrock, Vertex AI) ─────────── */}
      {provider.kind === 'cloud_creds' && (
        <div className="space-y-2 pt-1">
          <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
            {provider.credentials.map((credential) => (
              <Field key={credential.name} label={credential.label} htmlFor={`${bodyId}-${credential.name}`}>
                  <Input
                    id={`${bodyId}-${credential.name}`}
                    type={credential.secret ? 'password' : 'text'}
                    value={cloudValues[credential.name] ?? provider.saved_credentials[credential.name] ?? ''}
                    onChange={(e) => {
                      setCloudValues((values) => ({ ...values, [credential.name]: e.target.value }))
                      editedCredentials()
                    }}
                    placeholder={credential.placeholder}
                    autoComplete="off"
                    aria-describedby={credential.help ? `${bodyId}-${credential.name}-help` : undefined}
                    className="h-9 font-mono text-xs"
                    spellCheck={false}
                  />
                {credential.help && (
                  <p id={`${bodyId}-${credential.name}-help`} className={TEXT.hint}>
                    {credential.help}
                    {credential.help_url && (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="inline-flex items-center gap-0.5 text-(--color-text) underline underline-offset-2 hover:text-(--color-accent)"
                          onClick={() => void openExternalUrl(credential.help_url!)}
                        >
                          Open<span className="sr-only"> where to get the {credential.label}</span>
                        </button>
                      </>
                    )}
                  </p>
                )}
              </Field>
            ))}
          </div>
          <div className="flex pt-1 sm:justify-end">
            <Button
              type="button"
              size="sm"
              variant="primary"
              className="w-full sm:w-auto"
              onClick={() => { void handleSaveChecked() }}
              disabled={!canSave || saveBusy}
              pending={saving || saveCheck.phase === 'checking'}
            >
              {savingLabel}
            </Button>
          </div>
          {saveCheck.phase === 'failed' && (
            <SaveFailure
              message={saveCheck.message}
              busy={saveBusy}
              onRetry={() => { void handleSaveChecked() }}
              onSaveAnyway={() => { void handleSaveChecked({ skipCheck: true }) }}
            />
          )}
          {hasCloudCandidate && saveCheck.phase === 'idle' && (
            <p className={TEXT.hint}>
              These credentials are checked with {provider.label}, then saved.
            </p>
          )}
          {!hasCloudCandidate && provider.is_configured && (
            <p className={TEXT.hint}>
              Credentials saved. Type new values above only if you want to replace them.
            </p>
          )}
        </div>
      )}

      {/* ── The hosted model: the OpenAgentd account's, no key ───────── */}
      {provider.kind === 'account' && <HostedAccountPanel provider={provider} />}

      {/* ── Detected providers (local without base URL) ─────────────── */}
      {provider.kind !== 'api_key' && provider.kind !== 'oauth' && provider.kind !== 'cloud_creds' && provider.kind !== 'account' && !daemon && (
        <p className="text-meta leading-relaxed text-(--color-text-muted)">
          Detected from local environment or system credentials.
        </p>
      )}

      {/* ── Models panel ────────────────────────────────────────────── */}
      {models.length > 0 && !provider.is_disconnected && (
        <ModelsPanel
          providerId={provider.id}
          hostedPrices={isLocal}
          models={models}
          modelCosts={modelCosts}
          visibleModels={provider.visible_models}
          search={modelSearch}
          onSearchChange={setModelSearch}
          expanded={modelsExpanded}
          onToggle={() => setModelsExpanded((v) => !v)}
          onSaveVisibleModels={handleSaveVisibleModels}
          savingVisibleModels={saveVisibleModelsMutation.isPending}
          responsesApi={isLocal ? { models: provider.model_settings ?? {}, onChange: handleResponsesApi } : undefined}
        />
      )}
      {provider.kind === 'oauth' && oauthTarget && (
        <OAuthLoginDialog
          provider={provider}
          open
          onOpenChange={(open) => {
            if (!open) setOauthTarget(null)
          }}
          credentialId={multiCredential ? oauthTarget.credentialId : undefined}
          accountLabel={oauthTarget.label}
          renewsProviderSignIn={!hasStoredAccounts}
        />
      )}
      </div>
      </Collapsible>
    </div>
  )
}
