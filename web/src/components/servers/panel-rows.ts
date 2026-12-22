import { normalizeServerBaseUrl } from '@/lib/backend-switch'
import type { AppBackendStatus, SavedAppServer, ServerWatchState } from '@/lib/app-backend'

/**
 * The panel's pure row logic: which unlisted connected server gets a row,
 * and the line a watched row carries while the desktop follows it. Kept out
 * of the component so the component stays within its size ceiling.
 */

/**
 * The server the app is connected to when it is not in the saved list
 * (normalized), else null. An account bridge is not one: its computer has a
 * row of its own, from the account.
 */
export function unlistedConnectedUrl(status: AppBackendStatus | null, servers: SavedAppServer[]): string | null {
  if (!status || !(status.mode === 'external' || status.external)) return null
  if (status.account_device) return null
  const url = normalizeServerBaseUrl(status.base_url)
  return servers.some((server) => normalizeServerBaseUrl(server.base_url) === url) ? null : url
}

/**
 * The line under a computer added by address while the desktop watches it in
 * the background; `null` when it is not watched (the row then says whether
 * it answers, like any other).
 */
export function watchNote(state: ServerWatchState | undefined): { text: string; tone: 'ok' | 'warn' | 'error' | 'muted' } | null {
  switch (state) {
    case 'connected': return { text: 'Watching', tone: 'ok' }
    case 'connecting': return { text: 'Connecting…', tone: 'muted' }
    case 'reconnecting': return { text: "Reconnecting · can't reach it", tone: 'warn' }
    case 'key_rejected': return { text: 'Access key rejected · change it in Details', tone: 'error' }
    default: return null
  }
}
