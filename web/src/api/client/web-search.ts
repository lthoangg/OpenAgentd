/**
 * OpenAgentd API client — Settings → Web search: the ordered sources the
 * agent's `web` tool tries for a search (top to bottom, moving on when one fails),
 * the model each provider source searches with, the Exa / Firecrawl / treg
 * keys, and a test search.
 */

import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'

export type WebSearchService = 'exa' | 'firecrawl' | 'treg'

export type WebSearchKey = {
  saved: boolean
  /** Last four characters (`…3f9a`); the key itself never comes back. */
  hint: string | null
  /** Set in the server's environment, which wins over a saved key. */
  env_pinned: boolean
}

export type WebSearchSource = {
  /** `free`, `exa`, `firecrawl`, `treg`, or a model provider id (`codex`, `anthropic`, …). */
  id: string
  /** "Free search", "Exa", "ChatGPT search". */
  label: string
  kind: 'free' | 'key' | 'provider'
  /** Set up: a key saved, or the provider connected. */
  available: boolean
  /** In the order searches try. */
  enabled: boolean
  /** Skipped for now after a quota or key failure. */
  cooling: { reason: string; retry_in_s: number | null } | null
  /** Provider sources: the provider's name in Settings → Model providers. */
  provider_label?: string
  /** Provider sources: the model that searches (bare model id). */
  model?: string | null
  /** Keyed sources: the saved key. */
  key?: WebSearchKey
}

export type WebSearchSettings = {
  /** Source ids in the order searches try them. */
  order: string[]
  /** Provider id → model that searches. */
  models: Record<string, string>
  /** Every source: enabled ones first, in order. */
  sources: WebSearchSource[]
  keys: Record<WebSearchService, WebSearchKey>
  /** Connected providers without a built-in search. */
  no_search_providers: string[]
}

export type WebSearchSettingsUpdate = { order?: string[]; models?: Record<string, string> }

export type WebSearchTestResult = {
  ok: boolean
  count: number
  latency_ms: number
  error: string | null
  results: { title: string; href: string; body: string }[]
  answer?: string | null
}

const BASE = () => `${apiBaseUrl()}/settings/web-search`

async function send<T>(method: string, url: string, body: unknown, what: string): Promise<T> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!res.ok) await parseDetailOrThrow(res, what)
  return res.json()
}

export async function getWebSearchSettings(): Promise<WebSearchSettings> {
  const res = await fetch(BASE())
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/web-search')
  return res.json()
}

export function updateWebSearchSettings(body: WebSearchSettingsUpdate): Promise<WebSearchSettings> {
  return send('PUT', BASE(), body, 'PUT /settings/web-search')
}

/** Saves a key (its service joins the order); an empty one removes it. */
export function saveWebSearchKey(service: WebSearchService, apiKey: string): Promise<WebSearchKey> {
  return send('PUT', `${BASE()}/keys/${service}`, { api_key: apiKey }, `PUT /settings/web-search/keys/${service}`)
}

/** One search through `source`; `api_key` tries a key before it is saved, `model` a model. */
export function testWebSearch(body: { source: string; api_key?: string; model?: string }): Promise<WebSearchTestResult> {
  return send('POST', `${BASE()}/test`, body, 'POST /settings/web-search/test')
}
