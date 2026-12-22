/**
 * OpenAgentd API client — settings group: title, providers, OAuth.
 */

import { apiBaseUrl } from '../base-url'
import { readSSE } from '../sse'
import type { SSECallbacks } from '../sse'
import { parseDetailOrThrow } from './_shared'

/** Where a language server comes from (`appv3_tools::lsp::languages::Source`). */
export type LspServerSource = 'bundled' | 'managed' | 'path' | 'settings' | 'missing'

/** A checked language: its file types, the servers an edit would start, and how many projects run one now. */
export type LspLanguage = {
  id: string
  name: string
  extensions: string[]
  servers: { name: string; source: LspServerSource; install: string | null }[]
  running: number
}

export type LspToolsStatus = {
  /** Settings → Tools → Code checks; off stops the servers and skips checks. */
  enabled: boolean
  downloads_enabled: boolean
  python: { ty: boolean; ruff: boolean }
  typescript: {
    state: 'missing' | 'installing' | 'ready' | 'error'
    detail: string | null
    language_server_version: string
    typescript_version: string
  }
  /** Absent from a server that predates the language list. */
  languages?: LspLanguage[]
}

export async function installTypeScriptLsp(): Promise<LspToolsStatus> {
  const res = await fetch(`${apiBaseUrl()}/settings/lsp/typescript/install`, { method: 'POST' })
  if (!res.ok) await parseDetailOrThrow(res, 'POST /settings/lsp/typescript/install')
  return res.json()
}

export async function getLspSettings(): Promise<LspToolsStatus> {
  const res = await fetch(`${apiBaseUrl()}/settings/lsp`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/lsp')
  return res.json()
}

export async function updateLspSettings(body: { enabled: boolean }): Promise<LspToolsStatus> {
  const res = await fetch(`${apiBaseUrl()}/settings/lsp`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/lsp')
  return res.json()
}

export type SummarizationSettings = {
  /** null = use the auto-computed model-aware threshold */
  prompt_token_threshold: number | null
  /** Compact an idle session before its prompt cache expires (opt-in). */
  idle_compaction: boolean
  /** Share (1-100) of the compaction trigger needed for idle compaction; null = 70. */
  idle_compaction_percent: number | null
}

export async function getSummarizationSettings(): Promise<SummarizationSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/summarization`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/summarization')
  return res.json()
}

export async function updateSummarizationSettings(
  body: SummarizationSettings,
): Promise<SummarizationSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/summarization`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/summarization')
  return res.json()
}

export type TitleGenerationSettings = {
  enabled: boolean
  model: string
  /** Retitle the session from its summary after each compaction. */
  update_after_compaction: boolean
}

export async function getTitleGenerationSettings(): Promise<TitleGenerationSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/title-generation`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/title-generation')
  return res.json()
}

export type TitleGenerationUpdate = TitleGenerationSettings

export async function updateTitleGenerationSettings(
  body: TitleGenerationUpdate,
): Promise<TitleGenerationSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/title-generation`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/title-generation')
  return res.json()
}

export type GoalSettings = {
  /** Turns a new goal may run (1-1000); the plan review can change it per plan. */
  max_turns: number
  default_max_turns: number
  /** Goal turns may ask the user questions; off runs them unattended. */
  allow_questions: boolean
  /** "Approve and keep going" is the main button on a plan review. */
  keep_going_default: boolean
}

/**
 * Fields left out keep their stored values; ``max_turns: null`` restores the
 * default.
 */
export type GoalSettingsUpdate = {
  max_turns?: number | null
  allow_questions?: boolean
  keep_going_default?: boolean
}

export async function getGoalSettings(): Promise<GoalSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/goals`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/goals')
  return res.json()
}

export async function updateGoalSettings(body: GoalSettingsUpdate): Promise<GoalSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/goals`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/goals')
  return res.json()
}

/**
 * What the agent does when an ``ask_human`` question gets no reply within
 * its window: ``stop`` finishes the work that does not need the answer and
 * asks again in its reply; ``recommend`` goes on with its recommended options.
 */
export type NoReplyAction = 'stop' | 'recommend'

export type QuestionSettings = {
  on_no_reply: NoReplyAction
  /** Seconds a question waits for a reply before it expires. */
  reply_window_seconds: number
}

export async function getQuestionSettings(): Promise<QuestionSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/questions`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/questions')
  return res.json()
}

export async function updateQuestionSettings(body: { on_no_reply: NoReplyAction }): Promise<QuestionSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/questions`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/questions')
  return res.json()
}

/** What a permission rule does to the calls it matches. */
export type PermissionAction = 'allow' | 'ask' | 'deny'
export type PermissionPreset = 'developer' | 'ask_first' | 'restricted'

/** A rule as ``settings.yaml`` stores it (see ``appv3_core::runtime_settings::permissions``). */
export type PermissionRule = {
  tool?: string | null
  server?: string | null
  name?: string | null
  command?: string | null
  deletes?: boolean | null
  action?: string | null
}

export type PresetRules = {
  rules: PermissionRule[]
  /** The list differs from what the preset starts with. */
  edited: boolean
  /** Stored rules that do not parse: never applied. */
  problems: { index: number; message: string }[]
}

export type PermissionSettings = {
  preset: PermissionPreset
  presets: Record<PermissionPreset, PresetRules>
  /** The built-in tools' names. */
  tools: string[]
}

export async function getPermissionSettings(): Promise<PermissionSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/permissions`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/permissions')
  return res.json()
}

/** Switch the preset in use, replace its rules, or reset them to the preset's defaults. */
export async function updatePermissionSettings(body: { preset?: PermissionPreset; rules?: PermissionRule[]; reset?: boolean }): Promise<PermissionSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/permissions`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/permissions')
  return res.json()
}

export type TelemetrySettings = {
  /** Days local traces are kept before the daily sweep deletes them. */
  retention_days: number
  default_retention_days: number
  max_retention_days: number
}

/** ``retention_days: null`` restores the default. */
export type TelemetrySettingsUpdate = {
  retention_days: number | null
}

export async function getTelemetrySettings(): Promise<TelemetrySettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/telemetry`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/telemetry')
  return res.json()
}

export async function updateTelemetrySettings(body: TelemetrySettingsUpdate): Promise<TelemetrySettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/telemetry`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/telemetry')
  return res.json()
}

// ── /settings/usage-count ────────────────────────────────────────────────────

/** The daily anonymous usage count (``appv3_api::usage_count``). */
export type UsageCountSettings = {
  enabled: boolean
  /** Whether this build counts at all: an installed release on a desktop OS. */
  counting_build: boolean
  /** The environment variable that turns it off for this server, if any. */
  env_off: string | null
  kind: 'desktop' | 'server'
  /** The fields each count carries. */
  sends: string[]
}

export type UsageCountUpdate = {
  enabled?: boolean
}

export async function getUsageCountSettings(): Promise<UsageCountSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/usage-count`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/usage-count')
  return res.json()
}

export async function updateUsageCountSettings(body: UsageCountUpdate): Promise<UsageCountSettings> {
  const res = await fetch(`${apiBaseUrl()}/settings/usage-count`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/usage-count')
  return res.json()
}

// ── /settings/providers ──────────────────────────────────────────────────────

export type ModelCostInfo = {
  input?: number | null
  output?: number | null
  cache_read?: number | null
  cache_write?: number | null
}

export type ProviderInfo = {
  id: string
  label: string
  description: string
  kind: 'api_key' | 'oauth' | 'local' | 'cloud_creds' | 'account'
  credentials: Array<{
    name: string
    label: string
    secret: boolean
    required: boolean
    placeholder: string
    /** Where to find this value (and, for a token, which permission it needs). */
    help?: string
    /** Page that `help` describes, opened from the field's "Open" link. */
    help_url?: string
  }>
  saved_credentials: Record<string, string>
  env_var: string
  env_vars: string[]
  oauth_command: string
  docs_url: string
  is_configured: boolean
  is_saved: boolean
  is_reachable?: boolean | null
  cached_models: string[]
  visible_models: string[]
  is_disconnected: boolean
  public_access: boolean
  model_costs?: Record<string, ModelCostInfo>
  /**
   * Per-model choices, by model id: today only the self-hosted provider's
   * Responses API toggle. Omitted by older backends and empty elsewhere.
   */
  model_settings?: Record<string, ProviderModelSettings>
  /** Stored keys or OAuth accounts, in the order they are tried. */
  stored_credentials?: StoredCredential[]
  /** A key exported in the server's environment overrides the stored ones. */
  env_pinned?: boolean
  /**
   * The provider can hold several keys/accounts (poolable built-ins and
   * plugins that opt in). Omitted by older backends: treat as the previous
   * kind-based behaviour.
   */
  supports_multiple_credentials?: boolean
  /** Usage can be read per stored credential. Omitted by older backends. */
  supports_credential_usage?: boolean
  /**
   * The provider reports usage at all. Omitted by older backends: an API-key
   * provider is then still probed, and an OAuth one is assumed to have it.
   */
  supports_usage?: boolean
  /**
   * The hosted model only: a short tag of the signed-in account that names no
   * one, or null when signed out. Whatever the client holds about the
   * account is keyed by it, so another account is never shown it.
   */
  hosted_account?: string | null
}

export type StoredCredentialStatus = 'ready' | 'cooling_down' | 'needs_reconnect' | 'disabled'

/** One stored credential of a provider. Never carries a secret value. */
export type StoredCredential = {
  id: string
  label: string
  disabled: boolean
  kind: 'api_key' | 'oauth'
  /** Last characters of the key, e.g. `…3f9a`. */
  hint: string | null
  /** Non-secret values saved with it (base URLs, project ids). */
  settings: Record<string, string>
  status: StoredCredentialStatus
  in_use: boolean
  /** Unix seconds when a cooling-down credential is tried again. */
  cooldown_until: number | null
  cooldown_reason: 'rate_limit' | 'quota' | 'spend_limit' | 'auth' | string | null
}

export type ProviderCredentialsBody = {
  provider: string
  credentials: StoredCredential[]
  env_pinned?: boolean
}

export type ProvidersListBody = {
  providers: ProviderInfo[]
  has_any_configured: boolean
}

export type ProviderSaveRequest = {
  api_key?: string
  extra?: Record<string, string>
}

export type ProviderModelsResponse = {
  provider: string
  models: string[]
  source: 'provider'
  model_costs?: Record<string, ModelCostInfo>
  /** The provider's own error when it could not be asked. Omitted on success. */
  reason?: string | null
  /**
   * What kind of failure `reason` is, when the server could tell: the key
   * itself was refused (`key_rejected`), the provider could not be reached
   * (`unreachable`), or something else (`other`).
   */
  reason_kind?: 'key_rejected' | 'unreachable' | 'other' | null
  /** The hosted model only: why there are no models. */
  state?: HostedModelsState
}

/**
 * What asking the hosted model's endpoint found: ``ready`` (models listed),
 * ``signed_out``, ``unavailable`` (this account has no access),
 * ``unreachable`` (try again), ``malformed`` or ``empty``.
 */
export type HostedModelsState = 'ready' | 'signed_out' | 'unavailable' | 'unreachable' | 'malformed' | 'empty'

export type ProviderUsageWindow = {
  used_percent: number
  window_minutes?: number | null
  resets_at?: number | null
}

export type ProviderUsageLimit = {
  limit_id?: string | null
  limit_name?: string | null
  primary?: ProviderUsageWindow | null
  secondary?: ProviderUsageWindow | null
  credits?: {
    has_credits: boolean
    unlimited: boolean
    balance?: string | null
  } | null
  /** A spend cap. `reached` is authoritative over `credits.has_credits`. */
  spend?: {
    reached: boolean
    source?: string | null
    /** ISO 4217 code when the source reports money; absent for unknown units. */
    currency?: string | null
    limit?: number | null
    used?: number | null
    remaining?: number | null
    used_percent?: number | null
    resets_at?: number | null
  } | null
  plan_type?: string | null
  rate_limit_reached_type?: string | null
  reset_credits_available?: number | null
  period_start_at?: number | null
  period_end_at?: number | null
  /** A one-time allowance in tokens (the hosted model's); its period starts at the first request. */
  tokens?: { total: number; used: number; left: number } | null
  /** The allowance's length in days, for before its period starts. */
  days?: number | null
}

export type ProviderUsageResponse = {
  provider: string
  limits: ProviderUsageLimit[]
  /** Unix seconds the daemon fetched this snapshot. Omitted by older backends. */
  updated_at?: number
}

export type ProviderSaveResponse = {
  saved: boolean
  /**
   * `<provider>:<model>` the save set as the model while none was set;
   * `null` when one already was. Omitted by older backends.
   */
  default_model?: string | null
}

export type ProviderModelSettings = {
  /** Calls the model over the Responses API instead of chat completions. */
  responses_api: boolean
}

export type ProviderModelSettingsResponse = ProviderModelSettings & {
  provider: string
  model: string
}

export type ProviderVisibleModelsResponse = {
  provider: string
  visible_models: string[]
}

export type DefaultModelResponse = {
  /** The model now set, or `null` when none could be chosen. */
  provider_model: string | null
  /** Whether this call set it (a model already set is kept). */
  set: boolean
}

export type OAuthLoginEvent = {
  event: string
  message?: string
  verification_uri?: string
  user_code?: string
  expires_in?: number
  elapsed_s?: number
  suggested_model?: string
  reason?: string
  /** Account this login writes to; sent by multi-credential plugins on every progress event. */
  credential_id?: string
}

export async function listProviders(): Promise<ProvidersListBody> {
  const res = await fetch(`${apiBaseUrl()}/settings/providers`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/providers')
  return res.json()
}

export async function saveProvider(
  providerId: string,
  body: ProviderSaveRequest,
): Promise<ProviderSaveResponse> {
  const res = await fetch(`${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, `PUT /settings/providers/${providerId}`)
  return res.json()
}

export async function listProviderModels(
  providerId: string,
  /** `credential_id` lists with that one stored credential's own values (never the one in use). */
  body: { api_key?: string; extra?: Record<string, string>; credential_id?: string },
): Promise<ProviderModelsResponse> {
  const res = await fetch(`${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}/models`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, `POST /settings/providers/${providerId}/models`)
  return res.json()
}

export async function saveProviderVisibleModels(
  providerId: string,
  models: string[],
): Promise<ProviderVisibleModelsResponse> {
  const res = await fetch(`${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}/visible-models`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ models }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `PUT /settings/providers/${providerId}/visible-models`)
  return res.json()
}

export async function saveProviderModelSettings(
  providerId: string,
  model: string,
  settings: ProviderModelSettings,
): Promise<ProviderModelSettingsResponse> {
  const res = await fetch(`${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}/model-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, ...settings }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `PUT /settings/providers/${providerId}/model-settings`)
  return res.json()
}

/**
 * `force` skips the daemon's short usage cache (`force_refresh=true`). Only a
 * person pressing Refresh asks for it; polling and focus never do, and the
 * daemon still refuses it while the provider has said to wait.
 */
export async function getProviderUsage(providerId: string, credentialId?: string, force = false): Promise<ProviderUsageResponse> {
  const params: string[] = []
  if (credentialId) params.push(`credential_id=${encodeURIComponent(credentialId)}`)
  if (force) params.push('force_refresh=true')
  const query = params.length > 0 ? `?${params.join('&')}` : ''
  const res = await fetch(`${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}/usage${query}`)
  if (!res.ok) await parseDetailOrThrow(res, `GET /settings/providers/${providerId}/usage`)
  return res.json()
}

export type ProviderDisconnectResponse = {
  provider: string
  is_disconnected: boolean
}

export async function resetProviderUsage(providerId: string, credentialId?: string): Promise<ProviderUsageResponse> {
  const query = credentialId ? `?credential_id=${encodeURIComponent(credentialId)}` : ''
  const res = await fetch(`${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}/reset${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
  if (!res.ok) await parseDetailOrThrow(res, `POST /settings/providers/${providerId}/reset`)
  return res.json()
}

export async function disconnectProvider(
  providerId: string,
  disconnected: boolean,
): Promise<ProviderDisconnectResponse> {
  const res = await fetch(
    `${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}/disconnect`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ disconnected }),
    },
  )
  if (!res.ok) await parseDetailOrThrow(res, `PUT /settings/providers/${providerId}/disconnect`)
  return res.json()
}

/**
 * Set the model while none is set: an explicit
 * `<provider>:<model>`, or `{ provider }` to let the server pick that
 * provider's suggested model from its live list.
 */
export async function configureDefaultModel(target: string | { provider: string }): Promise<DefaultModelResponse> {
  const body = typeof target === 'string' ? { provider_model: target } : { provider: target.provider }
  const res = await fetch(`${apiBaseUrl()}/settings/default-model`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'POST /settings/default-model')
  return res.json()
}

export function oauthLoginStream(
  providerId: string,
  callbacks: SSECallbacks & { onOAuthEvent?: (event: OAuthLoginEvent) => void },
  signal?: AbortSignal,
  mode?: 'browser',
  /** Reconnect this account; without it a new account is added. */
  credentialId?: string,
): void {
  const params = new URLSearchParams()
  if (mode) params.set('mode', mode)
  if (credentialId) params.set('credential_id', credentialId)
  const query = params.toString() ? `?${params.toString()}` : ''
  fetch(`${apiBaseUrl()}/auth/${encodeURIComponent(providerId)}/login${query}`, { signal })
    .then((res) => {
      if (!res.ok) throw new Error(`GET /auth/${providerId}/login failed: ${res.status}`)
      readSSE(res, {
        ...callbacks,
        onEvent: (type, data) => {
          const payload = data as Omit<OAuthLoginEvent, 'event'>
          callbacks.onOAuthEvent?.({ event: type, ...payload })
          callbacks.onEvent(type, data)
        },
      })
    })
    .catch((err) => { if (err.name !== 'AbortError') callbacks.onError?.(err) })
}

/** Sign out one account (`credentialId`) or every account of the provider. */
export async function disconnectOauthProvider(providerId: string, credentialId?: string): Promise<{ ok: boolean; provider: string }> {
  const query = credentialId ? `?credential_id=${encodeURIComponent(credentialId)}` : ''
  const res = await fetch(`${apiBaseUrl()}/auth/${encodeURIComponent(providerId)}${query}`, {
    method: 'DELETE',
  })
  if (!res.ok) await parseDetailOrThrow(res, `DELETE /auth/${providerId}`)
  return res.json()
}

export async function submitOAuthCallback(
  providerId: string,
  code: string,
  /** Account the login stream reported (or the one being reconnected). */
  credentialId?: string,
): Promise<{ ok: boolean; suggested_model?: string }> {
  const res = await fetch(`${apiBaseUrl()}/auth/${encodeURIComponent(providerId)}/callback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentialId ? { code, credential_id: credentialId } : { code }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `POST /auth/${providerId}/callback`)
  return res.json()
}

// ── /settings/providers/{id}/credentials ────────────────────────────────────

function credentialsUrl(providerId: string, credentialId?: string): string {
  const base = `${apiBaseUrl()}/settings/providers/${encodeURIComponent(providerId)}/credentials`
  return credentialId ? `${base}/${encodeURIComponent(credentialId)}` : base
}

/** Add another key (or set of values) to a provider. */
export async function addProviderCredential(
  providerId: string,
  body: { label?: string; api_key?: string; extra?: Record<string, string> },
): Promise<StoredCredential & Pick<ProviderSaveResponse, 'default_model'>> {
  const res = await fetch(credentialsUrl(providerId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, `POST /settings/providers/${providerId}/credentials`)
  return res.json()
}

/** Rename, enable/disable, or replace values of one credential. */
export async function updateProviderCredential(
  providerId: string,
  credentialId: string,
  body: { label?: string; disabled?: boolean; api_key?: string; extra?: Record<string, string> },
): Promise<StoredCredential> {
  const res = await fetch(credentialsUrl(providerId, credentialId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, `PATCH /settings/providers/${providerId}/credentials/${credentialId}`)
  return res.json()
}

export async function deleteProviderCredential(providerId: string, credentialId: string): Promise<{ ok: boolean }> {
  const res = await fetch(credentialsUrl(providerId, credentialId), { method: 'DELETE' })
  if (!res.ok) await parseDetailOrThrow(res, `DELETE /settings/providers/${providerId}/credentials/${credentialId}`)
  return res.json()
}

/** Set the priority order; `ids` must list every credential once. */
export async function orderProviderCredentials(providerId: string, ids: string[]): Promise<ProviderCredentialsBody> {
  const res = await fetch(`${credentialsUrl(providerId)}/order`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `PUT /settings/providers/${providerId}/credentials/order`)
  return res.json()
}
