import { failureToast } from '@/lib/failure-toast'
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, ExternalLink, Loader2, ShieldCheck } from 'lucide-react'

import type { ProviderInfo, ProvidersListBody } from '@/api/client'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { Chip, type ChipTone } from '@/components/ui/chip'
import { cn } from '@/lib/utils'
import { queryKeys, useAddProviderCredentialMutation, useDisconnectOauthProviderMutation, useDisconnectProviderMutation, useProviderModelsMutation, useSaveProviderMutation, useSaveProviderVisibleModelsMutation } from '@/queries'
import { openExternalUrl } from '@/lib/open-external'
import { useToastStore } from '@/stores/useToastStore'
import { DAEMON_BASE_URL, providerKindLabel, supportsCredentialUsage, supportsMultipleCredentials, supportsUsage } from './providerUtils'
import { ProviderUsageBlock } from './ProfileUsage'
import { ModelsPanel } from './ModelsPanel'
import { OAuthLoginDialog } from './OAuthLoginDialog'
import { CredentialList, ProviderSignInRow } from './CredentialList'

/** Kind as a person reads it in the row's subline. */
function kindSubline(kind: ProviderInfo['kind']): string {
  if (kind === 'oauth') return 'Sign-in'
  if (kind === 'local') return 'Local server'
  return providerKindLabel(kind)
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

/** What a check of the credentials found; Test and the form's one button both ask for one. */
type CheckResult = { ok: true; count: number } | { ok: false; title: string; message: string }

/** Where Connect (Save, once something is stored) is: it checks the key first, then stores it. */
type SaveCheck = { phase: 'idle' | 'checking' | 'verified' } | { phase: 'failed'; message: string }

/** A failed check, inline under the form: why, with Retry and Save anyway. */
function SaveFailure({ message, onRetry, onSaveAnyway, busy }: { message: string; onRetry: () => void; onSaveAnyway: () => void; busy: boolean }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-sm bg-(--color-error-subtle) px-3 py-2">
      <p className="min-w-0 flex-1 basis-48 text-xs text-(--color-error)">{message}</p>
      <div className="flex shrink-0 items-center gap-1">
        <Button type="button" size="xs" variant="secondary" onClick={onRetry} disabled={busy}>Retry</Button>
        <Button type="button" size="xs" variant="quiet" onClick={onSaveAnyway} disabled={busy}>Save anyway</Button>
      </div>
    </div>
  )
}

/**
 * One provider as a row in the Providers list: name, what it is, and its
 * state; opening it shows keys, usage and models. `defaultExpanded` is for a
 * standalone render; the list opens rows on demand.
 */
export function ProviderCard({ provider, defaultExpanded = true }: { provider: ProviderInfo; defaultExpanded?: boolean }) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [apiKey, setApiKey] = useState('')
  const [keyLabel, setKeyLabel] = useState('')
  const daemonVar = DAEMON_BASE_URL[provider.id]?.var
  const [baseUrl, setBaseUrl] = useState(() => (daemonVar ? provider.saved_credentials?.[daemonVar] : '') ?? '')

  const [cloudValues, setCloudValues] = useState<Record<string, string>>({})
  const [verifiedKey, setVerifiedKey] = useState('')
  const [verifiedCloudSignature, setVerifiedCloudSignature] = useState('')
  const [hasReachabilityFailure, setHasReachabilityFailure] = useState(false)
  const [saveCheck, setSaveCheck] = useState<SaveCheck>({ phase: 'idle' })
  // `null`: closed. `{}`: connect or add an account. `{credentialId}`: reconnect it.
  const [oauthTarget, setOauthTarget] = useState<{ credentialId?: string; label?: string } | null>(null)
  const [modelsExpanded, setModelsExpanded] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const modelsMutation = useProviderModelsMutation()
  const saveMutation = useSaveProviderMutation()
  const addCredentialMutation = useAddProviderCredentialMutation()
  const saveVisibleModelsMutation = useSaveProviderVisibleModelsMutation()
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

  // Reads what an explicit check put in the cache (here and in eagerModels);
  // it never fetches on its own.
  const autoModelsQ = useQuery({
    queryKey: queryKeys.settings.providerModels(provider.id),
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
    const justListed = modelsMutation.data?.models
    if (justListed) return justListed
    // Without a live connection there is nothing to show: a cached list from a
    // provider whose credentials stopped working would offer unusable models.
    if (!provider.is_configured) return []
    return autoModelsQ.data?.models ?? provider.cached_models ?? []
  }, [autoModelsQ.data?.models, modelsMutation.data?.models, provider.cached_models, provider.is_configured])

  const modelCosts = useMemo(() => {
    return {
      ...(provider.model_costs ?? {}),
      ...(autoModelsQ.data?.model_costs ?? {}),
      ...(modelsMutation.data?.model_costs ?? {}),
    }
  }, [autoModelsQ.data?.model_costs, modelsMutation.data?.model_costs, provider.model_costs])

  /** Asks the provider for its models with the typed (or stored) credentials. */
  const runCheck = async (extraOverride?: Record<string, string>): Promise<CheckResult> => {
    const extra = provider.kind === 'cloud_creds' ? cloudExtra : (extraOverride ?? extraForRequest)
    try {
      const listed = await modelsMutation.mutateAsync({
        providerId: provider.id,
        apiKey: trimmedKey,
        extra,
      })
      queryClient.setQueryData(queryKeys.settings.providerModels(provider.id), listed)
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
      setHasReachabilityFailure(!reachedProvider)
      if (reachedProvider) {
        setVerifiedKey(trimmedKey)
        if (provider.kind === 'cloud_creds') setVerifiedCloudSignature(cloudSignature)
        setModelsExpanded(true)
        if (provider.is_configured) {
          // Only the provider-wide reading: each account's usage is its own row's.
          void queryClient.invalidateQueries({ queryKey: queryKeys.settings.providerUsage(provider.id), exact: true })
        }
        return { ok: true, count: listed.models.length }
      }
      return { ok: false, title: 'Unreachable', message: `${provider.label} did not answer. Check the key or the address.` }
    } catch (err) {
      setHasReachabilityFailure(true)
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
      setSaveCheck({ phase: 'checking' })
      const result = await runCheck()
      if (!result.ok) {
        setSaveCheck({ phase: 'failed', message: result.message })
        return
      }
    }
    setSaveCheck({ phase: options.skipCheck ? 'idle' : 'verified' })
    await handleSave()
    setSaveCheck({ phase: 'idle' })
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
        setVerifiedKey('')
        push({ tone: 'success', title: 'Key added', description: `${provider.label} tries it after your other keys.` })
        return
      }
      await saveMutation.mutateAsync({
        providerId: provider.id,
        body: { api_key: provider.kind === 'cloud_creds' ? '' : trimmedKey, extra: extraForSave },
      })
      setApiKey('')
      setVerifiedKey('')
      setCloudValues({})
      setVerifiedCloudSignature('')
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
  const isConnected = provider.is_configured || (provider.kind === 'oauth' && provider.is_saved)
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
    modelCount > 0 ? plural(modelCount, 'model') : null,
  ].filter(Boolean).join(' · ')
  const status: { label: string; tone: ChipTone; dot: boolean } = isConfiguredButUnreachable
    ? { label: 'Unreachable', tone: 'warning', dot: true }
    : provider.is_disconnected
      ? { label: 'Hidden from pickers', tone: 'neutral', dot: false }
      : isConnected
        ? { label: 'Connected', tone: 'success', dot: true }
        : { label: provider.kind === 'local' ? 'Not detected' : 'Not connected', tone: 'neutral', dot: false }
  const bodyId = `provider-${provider.id}-details`

  return (
    <div className="group" data-provider={provider.id}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={() => setExpanded((v) => !v)}
        // A grid, so one chip can sit under the subline on phones (giving the
        // subline the full width) and beside the text from md.
        className="grid min-h-14 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left transition-colors hover:bg-(--color-fill-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--focus-ring) md:grid-cols-[minmax(0,1fr)_auto_auto] md:px-4"
      >
        <span className="col-start-1 row-start-1 min-w-0">
          <span className="block truncate text-sm font-medium text-(--color-text)">{provider.label}</span>
          <span data-provider-subline="" className="block text-xs text-(--color-text-muted) md:truncate">{subline}</span>
        </span>
        <span className="col-start-1 row-start-2 justify-self-start md:col-start-2 md:row-start-1">
          <Chip tone={status.tone} dot={status.dot}>{status.label}</Chip>
        </span>
        <ChevronRight
          size={14}
          aria-hidden="true"
          className={cn('col-start-2 row-span-2 row-start-1 shrink-0 text-(--color-text-subtle) transition-transform duration-(--motion-fast) md:col-start-3 md:row-span-1', expanded && 'rotate-90')}
        />
      </button>

      {expanded && (
      <div id={bodyId} className="space-y-4 border-t border-(--color-border-subtle) px-3 py-4 md:px-4">

      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-60 text-xs text-(--color-text-muted) leading-relaxed">{provider.description}</p>
        <div className="flex shrink-0 items-center gap-1">
          {canTestStored && (
            <Button type="button" size="xs" variant="quiet" onClick={handleListModels} disabled={listing}>
              {listing && <Loader2 size={12} className="mr-1 animate-spin" aria-hidden="true" />}
              Test
            </Button>
          )}
          {(isConnected || isConfiguredButUnreachable) && (
            <Button
              type="button"
              size="xs"
              variant="quiet"
              onClick={() => void handleDisconnect(!provider.is_disconnected)}
              disabled={disconnectMutation.isPending}
            >
              {disconnectMutation.isPending && <Loader2 size={12} className="mr-1 animate-spin" aria-hidden="true" />}
              {provider.is_disconnected ? 'Show in pickers' : 'Hide from pickers'}
            </Button>
          )}
          {provider.docs_url && (
            <Button
              type="button"
              size="xs"
              variant="quiet"
              onClick={() => void openExternalUrl(provider.docs_url)}
            >
              Docs <ExternalLink size={12} aria-hidden="true" className="ml-1" />
            </Button>
          )}
        </div>
      </div>

      {/* ── API-key controls ─────────────────────────────────────────── */}
      {provider.kind === 'api_key' && (
        <div className="space-y-2 pt-1">
          {hasCredentialList && <CredentialList provider={provider} />}
          {hasStoredKeys && (
            <p className="pt-1 text-xs font-medium text-(--color-text)">Add another key</p>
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
                  setVerifiedKey('')
                  setSaveCheck({ phase: 'idle' })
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
            >
              {(saving || saveCheck.phase === 'checking') && <Loader2 className="h-3 w-3 animate-spin mr-1.5" aria-hidden="true" />}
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
            <label className="block">
              <span className="text-xs font-medium text-(--color-text)">Base URL</span>
              <Input
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={daemon.placeholder}
                autoComplete="off"
                className="mt-2 h-9 font-mono text-xs"
                spellCheck={false}
              />
            </label>
          )}
          {hasCandidateKey && saveCheck.phase === 'idle' && (
            <p className="text-xs leading-relaxed text-(--color-text-muted)">
              The key is checked with {provider.label}, then saved.{hasStoredKeys ? ' It is tried after your other keys.' : ''}
            </p>
          )}
          {!hasCandidateKey && provider.public_access && !provider.is_configured && (
            <p className="text-meta leading-relaxed text-(--color-text-muted)">
              Free models are available without an API key. Add a key to use paid models.
            </p>
          )}
          {!hasCandidateKey && hasStoredKeys && storedCredentials.length === 1 && !provider.env_pinned && (
            <p className="text-meta leading-relaxed text-(--color-text-muted)">
              Add a second key to keep working when this one hits a rate limit or quota.
            </p>
          )}
          {!hasCandidateKey && provider.is_configured && !hasStoredKeys && !provider.env_pinned && (
            <p className="text-meta leading-relaxed text-(--color-text-muted)">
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
              <ShieldCheck size={12} aria-hidden="true" className="mr-1.5" />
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
                <ShieldCheck size={12} aria-hidden="true" className="mr-1.5" />
                Reconnect
              </Button>
              <Button
                type="button"
                size="sm"
                variant="quiet"
                className="w-full sm:w-auto text-(--color-error) hover:text-(--color-error)"
                onClick={() => setConfirmSignOut(true)}
                disabled={disconnectOauthMutation.isPending}
              >
                {disconnectOauthMutation.isPending ? (
                  <Loader2 className="h-3 w-3 animate-spin mr-1.5" aria-hidden="true" />
                ) : null}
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
              <ShieldCheck size={12} aria-hidden="true" className="mr-1.5" />
              Connect
            </Button>
          )}
        </div>
        </div>
      )}

      {/* API-key, local and cloud providers keep one provider-wide usage block; it mounts only while the details are open. */}
      {provider.kind !== 'oauth' && usageAvailable && (
        <div className="space-y-2 pt-1">
          <ProviderUsageBlock providerId={provider.id} label={provider.label} />
        </div>
      )}

      {/* ── Local server (Ollama, LM Studio, Unsloth Studio, …) — base URL required, key optional ── */}
      {isLocal && daemon && (
        <div className="space-y-2 pt-1">
          <label className="block">
            <span className="text-xs font-medium text-(--color-text)">Base URL</span>
            <Input
              type="url"
              value={baseUrl}
              onChange={(e) => { setBaseUrl(e.target.value); setSaveCheck({ phase: 'idle' }) }}
              placeholder={daemon.placeholder}
              autoComplete="off"
              className="mt-1 h-9 font-mono text-xs"
              spellCheck={false}
              required
              aria-invalid={saveCheck.phase === 'failed' && !effectiveBaseUrl ? true : undefined}
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-(--color-text)">API key <span className="font-normal text-(--color-text-muted)">(optional)</span></span>
            <Input
              type="password"
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value)
                setVerifiedKey('')
                setSaveCheck({ phase: 'idle' })
              }}
              placeholder="Leave blank if the server needs no key"
              autoComplete="off"
              className="mt-1 h-9 font-mono text-xs"
            />
          </label>
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => { void handleSaveChecked() }}
              disabled={saveBusy || !canSave}
            >
              {(saving || saveCheck.phase === 'checking') && <Loader2 className="h-3 w-3 animate-spin mr-1.5" aria-hidden="true" />}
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
          <p className="text-meta leading-relaxed text-(--color-text-muted)">
            The address of the server: <span className="font-mono text-(--color-text)">http://localhost:11434/v1</span> (Ollama), <span className="font-mono text-(--color-text)">http://localhost:1234/v1</span> (LM Studio) or <span className="font-mono text-(--color-text)">http://localhost:8888/v1</span> (Unsloth Studio).
          </p>
        </div>
      )}

      {/* ── Cloud credential providers (Bedrock, Vertex AI) ─────────── */}
      {provider.kind === 'cloud_creds' && (
        <div className="space-y-2 pt-1">
          <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
            {provider.credentials.map((credential) => (
              <div key={credential.name}>
                <label className="block">
                  <span className="text-xs font-medium text-(--color-text)">{credential.label}</span>
                  <Input
                    type={credential.secret ? 'password' : 'text'}
                    value={cloudValues[credential.name] ?? provider.saved_credentials[credential.name] ?? ''}
                    onChange={(e) => {
                      setCloudValues((values) => ({ ...values, [credential.name]: e.target.value }))
                      setVerifiedCloudSignature('')
                      setSaveCheck({ phase: 'idle' })
                    }}
                    placeholder={credential.placeholder}
                    autoComplete="off"
                    aria-describedby={credential.help ? `${bodyId}-${credential.name}-help` : undefined}
                    className="mt-2 h-9 font-mono text-xs"
                    spellCheck={false}
                  />
                </label>
                {credential.help && (
                  <p id={`${bodyId}-${credential.name}-help`} className="mt-1.5 text-meta leading-relaxed text-(--color-text-muted)">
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
                          <ExternalLink size={12} aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </p>
                )}
              </div>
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
            >
              {(saving || saveCheck.phase === 'checking') && <Loader2 className="h-3 w-3 animate-spin mr-1.5" aria-hidden="true" />}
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
            <p className="text-xs leading-relaxed text-(--color-text-muted)">
              These credentials are checked with {provider.label}, then saved.
            </p>
          )}
          {!hasCloudCandidate && provider.is_configured && (
            <p className="text-meta leading-relaxed text-(--color-text-muted)">
              Credentials saved. Type new values above only if you want to replace them.
            </p>
          )}
        </div>
      )}

      {/* ── Detected providers (local without base URL) ─────────────── */}
      {provider.kind !== 'api_key' && provider.kind !== 'oauth' && provider.kind !== 'cloud_creds' && !daemon && (
        <p className="text-meta leading-relaxed text-(--color-text-muted)">
          Detected from local environment or system credentials.
        </p>
      )}

      {/* ── Models panel ────────────────────────────────────────────── */}
      {models.length > 0 && !provider.is_disconnected && (
        <ModelsPanel
          providerId={provider.id}
          models={models}
          modelCosts={modelCosts}
          visibleModels={provider.visible_models}
          search={modelSearch}
          onSearchChange={setModelSearch}
          expanded={modelsExpanded}
          onToggle={() => setModelsExpanded((v) => !v)}
          onSaveVisibleModels={handleSaveVisibleModels}
          savingVisibleModels={saveVisibleModelsMutation.isPending}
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
      )}
    </div>
  )
}
