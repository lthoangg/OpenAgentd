import type { ModelCostInfo, OAuthLoginEvent, ProviderInfo } from '@/api/client'

export const MODEL_LONG_PRESS_MS = 520
export const MODEL_LONG_PRESS_MOVE_TOLERANCE = 10

export function providerKindLabel(kind: ProviderInfo['kind']): string {
  if (kind === 'api_key') return 'API key'
  if (kind === 'oauth') return 'OAuth'
  if (kind === 'local') return 'Local'
  if (kind === 'account') return 'OpenAgentd account'
  return 'Cloud credentials'
}

/** Kind as a person reads it in a provider row's subline. */
export function kindSubline(kind: ProviderInfo['kind']): string {
  if (kind === 'oauth') return 'Sign-in'
  if (kind === 'local') return 'Self-hosted server'
  return providerKindLabel(kind)
}

/** Built-in OAuth providers with per-account usage; the fallback for backends that omit `supports_credential_usage`. */
const BUILTIN_CREDENTIAL_USAGE = new Set(['codex', 'copilot', 'grok'])

/**
 * Whether a provider is the user's: configured or saved, except the hosted
 * model (`kind: 'account'`), where being signed in is not access. It is
 * connected once its endpoint listed models for the account (which the
 * server keeps only after the user chose it).
 */
export function isConnectedProvider(provider: ProviderInfo): boolean {
  if (provider.kind === 'account') return provider.is_configured && (provider.cached_models?.length ?? 0) > 0
  return provider.is_configured || provider.is_saved
}

/**
 * Whether the card manages several keys/accounts as a list. The backend flag
 * wins; without it (older backend) every API-key and OAuth provider did.
 */
export function supportsMultipleCredentials(provider: ProviderInfo): boolean {
  if (provider.kind !== 'api_key' && provider.kind !== 'oauth') return false
  return provider.supports_multiple_credentials ?? true
}

/**
 * Whether the provider reports usage at all. The backend flag wins; an older
 * backend omits it, and every provider was then probed, so only an explicit
 * `false` opts out.
 */
export function supportsUsage(provider: ProviderInfo): boolean {
  return provider.supports_usage !== false
}

/** Whether usage can be shown per stored credential (backend flag, else the built-in set). */
export function supportsCredentialUsage(provider: ProviderInfo): boolean {
  if (!supportsUsage(provider)) return false
  return provider.supports_credential_usage ?? (provider.kind === 'oauth' && BUILTIN_CREDENTIAL_USAGE.has(provider.id))
}

export function formatTokenPrice(usdPerMillion: number): string {
  if (usdPerMillion === 0) return '$0'
  if (Number.isInteger(usdPerMillion)) {
    return `$${usdPerMillion}`
  }
  if (usdPerMillion < 0.1) {
    return `$${usdPerMillion.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`
  }
  return `$${usdPerMillion.toFixed(2)}`
}

/**
 * The price badge of a model row. `hosted`: the price is a hosted
 * provider's for the same model (a self-hosted server's models), so a paid
 * one reads as an estimate.
 */
export function formatModelPriceBadge(cost?: ModelCostInfo, hosted = false): { label: string; isFree: boolean } | null {
  const badge = priceBadge(cost)
  if (!badge || badge.isFree || !hosted) return badge
  return { label: `Hosted price ${badge.label} (estimate)`, isFree: false }
}

function priceBadge(cost?: ModelCostInfo): { label: string; isFree: boolean } | null {
  if (!cost) return null
  const { input, output } = cost
  const hasInput = typeof input === 'number'
  const hasOutput = typeof output === 'number'

  if (!hasInput && !hasOutput) return null

  if (input === 0 && output === 0) {
    return { label: 'Free', isFree: true }
  }

  if (hasInput && hasOutput) {
    return {
      label: `${formatTokenPrice(input)} in · ${formatTokenPrice(output)} out / 1M`,
      isFree: false,
    }
  }

  if (hasInput) {
    return {
      label: `${formatTokenPrice(input)} in / 1M`,
      isFree: false,
    }
  }

  return {
    label: `${formatTokenPrice(output!)} out / 1M`,
    isFree: false,
  }
}

export function formatModelPriceTooltip(cost?: ModelCostInfo, hosted = false): string | null {
  const prices = priceTooltip(cost)
  if (!prices || !hosted || priceBadge(cost)?.isFree) return prices
  return `A hosted provider's list price for this model, used to estimate cost. Your own server doesn't charge it. ${prices}`
}

function priceTooltip(cost?: ModelCostInfo): string | null {
  if (!cost) return null
  const { input, output, cache_read, cache_write } = cost
  const hasInput = typeof input === 'number'
  const hasOutput = typeof output === 'number'
  const hasCacheRead = typeof cache_read === 'number'
  const hasCacheWrite = typeof cache_write === 'number'

  if (!hasInput && !hasOutput && !hasCacheRead && !hasCacheWrite) return null

  if (input === 0 && output === 0 && !hasCacheRead && !hasCacheWrite) {
    return 'Free (no token cost)'
  }

  const lines: string[] = []
  if (hasInput) {
    lines.push(`Input: ${formatTokenPrice(input)} / 1M tokens`)
  }
  if (hasOutput) {
    lines.push(`Output: ${formatTokenPrice(output)} / 1M tokens`)
  }
  if (hasCacheRead) {
    lines.push(`Cache read: ${formatTokenPrice(cache_read)} / 1M tokens`)
  }
  if (hasCacheWrite) {
    lines.push(`Cache write: ${formatTokenPrice(cache_write)} / 1M tokens`)
  }

  return lines.join(' · ')
}

/** Daemon-style providers expose a base URL the backend reads (and persists
 *  via the Save endpoint). Each entry names the env var and a placeholder
 *  with the address this class of server usually listens on. `local` has no
 *  default: its base URL is required. */
export const DAEMON_BASE_URL: Record<string, { var: string; placeholder: string }> = {
  router9: { var: 'ROUTER9_BASE_URL', placeholder: 'http://localhost:20128/v1' },
  cliproxy: { var: 'CLIPROXY_BASE_URL', placeholder: 'http://localhost:8317/v1' },
  local: { var: 'LOCALAI_BASE_URL', placeholder: 'http://localhost:11434/v1' },
}

export function eventLabel(event: OAuthLoginEvent): string {
  if (event.event === 'started') return 'Starting…'
  if (event.event === 'device_code') return 'Waiting for you to sign in'
  if (event.event === 'polling' && typeof event.elapsed_s === 'number') return `Waiting for you to sign in (${event.elapsed_s}s)`
  if (event.event === 'token_acquired') return 'Signed in. Checking your account…'
  if (event.event === 'verifying') return 'Checking your account…'
  if (event.event === 'success') return 'Signed in'
  if (event.event === 'failed') return "Couldn't sign in"
  return event.message || event.event.replaceAll('_', ' ')
}

export function deviceCodeHelp(providerId: string): string {
  if (providerId === 'codex') {
    return 'For a personal ChatGPT account. Keep this window open until you have signed in.'
  }
  if (providerId === 'copilot') {
    return 'Enter it on GitHub to let Copilot in. Keep this window open until you have signed in.'
  }
  return 'Enter it on the sign-in page. Keep this window open until you have signed in.'
}
