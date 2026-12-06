/**
 * OpenAgentd API client — Settings → Web search: where the agent's
 * `web_search` tool gets results, the Exa / Firecrawl keys, and a test search.
 */

import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'

export type WebSearchSource = 'free' | 'exa' | 'firecrawl' | 'model'
export type WebSearchService = 'exa' | 'firecrawl'

export type WebSearchKey = {
  saved: boolean
  /** Last four characters (`…3f9a`); the key itself never comes back. */
  hint: string | null
  /** Set in the server's environment, which wins over a saved key. */
  env_pinned: boolean
}

export type WebSearchSettings = {
  source: WebSearchSource
  /** `<provider>:<model>` used when `source` is `model`. */
  model: string
  fallback: boolean
  keys: Record<WebSearchService, WebSearchKey>
  /** Model providers with built-in search. */
  model_providers: { id: string; label: string }[]
}

export type WebSearchSettingsUpdate = Partial<Pick<WebSearchSettings, 'source' | 'model' | 'fallback'>>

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

/** Saves a key; an empty one removes it. */
export function saveWebSearchKey(service: WebSearchService, apiKey: string): Promise<WebSearchKey> {
  return send('PUT', `${BASE()}/keys/${service}`, { api_key: apiKey }, `PUT /settings/web-search/keys/${service}`)
}

/** One search through `source`; `api_key` tries a key before it is saved. */
export function testWebSearch(body: { source: WebSearchSource; api_key?: string; model?: string }): Promise<WebSearchTestResult> {
  return send('POST', `${BASE()}/test`, body, 'POST /settings/web-search/test')
}
