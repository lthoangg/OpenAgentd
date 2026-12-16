/**
 * Automatic plugin updates (`/plugins/updates`, v3 `api.plugin_updates`).
 * Not in the `@/api/client` barrel: only Settings → Plugins loads it.
 */
import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'

/** Where an installed marketplace plugin came from and how it updates. */
export interface PluginInstallRecord {
  rev: string
  marketplace: boolean
  /** Seconds since the Unix epoch. */
  updated_at?: number
  previous_rev?: string
  /** The last update needed no OK. */
  auto_updated?: boolean
  /** A newer version that did not load, so the previous one was put back. */
  rolled_back?: string
  /** A newer version that asks for more, waiting for an OK. */
  pending?: { rev: string; asks: string[] }
}

export interface PluginUpdates {
  auto: boolean
  /** False when the marketplace is turned off: nothing updates. */
  marketplace: boolean
  plugins: Record<string, PluginInstallRecord>
}

/** Update records (v3; `capabilities` includes "api.plugin_updates"). */
export async function getPluginUpdates(): Promise<PluginUpdates> {
  const res = await fetch(`${apiBaseUrl()}/plugins/updates`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /plugins/updates')
  return res.json()
}

export async function setPluginAutoUpdate(auto: boolean): Promise<PluginUpdates> {
  const res = await fetch(`${apiBaseUrl()}/plugins/updates`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ auto }),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /plugins/updates')
  return res.json()
}

/** Installs the plugin's newest version, after the user saw what it asks for. */
export async function updatePlugin(name: string): Promise<void> {
  const res = await fetch(`${apiBaseUrl()}/plugins/bundles/${encodeURIComponent(name)}/update`, { method: 'POST' })
  if (!res.ok) await parseDetailOrThrow(res, `POST /plugins/bundles/${name}/update`)
}
