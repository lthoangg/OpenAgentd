/**
 * Built-in web preview client (`/api/preview`).
 *
 * The backend starts a loopback listener per preview target and returns its
 * origin (`http://127.0.0.1:<port>`). The dock frames that origin, which is
 * separate from the app, so the previewed page cannot reach the app's
 * storage or access key.
 *
 * That listener is on the *server's* loopback. When the backend runs on
 * another device, the native shell (mobile app, desktop window on a remote
 * server) runs a relay on this device's loopback that tunnels to it
 * (`preview_relay_open`), and the dock frames the relay's origin instead.
 * A computer of the account counts as another device too: the app reaches
 * it through a bridge on this device's loopback, so its address looks local
 * while its preview listeners are not.
 * A plain browser on another device has no relay, so it cannot preview.
 */

import { apiBaseUrl } from './base-url'
import { parseDetailOrThrow } from './client/_shared'
import { getPlatform } from '@/hooks/use-platform'
import { isMobileApp } from '@/lib/mobile-app'
import { isAccountBridgeUrl } from '@/lib/app-backend'
import { MOBILE_QUERY } from '@/hooks/use-mobile'

/** A screen size the agent asks a page to be laid out at (`preview` open's `device`). */
export type AgentDevice = 'phone' | 'tablet' | 'desktop'
/** Which way up the agent asks for its `device` (`preview` open's `orientation`); none: the device's own. */
export type AgentOrientation = 'portrait' | 'landscape'

/** What a preview tab shows: a local dev server URL or a workspace file, at the agent's `device` size when it asked for one. */
export type PreviewTarget = ({ kind: 'url'; url: string } | { kind: 'file'; path: string }) & { device?: AgentDevice; orientation?: AgentOrientation }

export interface PreviewInfo {
  id: string
  workspace: string
  kind: 'url' | 'file'
  /** Proxied origin (`http://localhost:5173`) or the served directory. */
  target: string
  /** The listener's port on the server (also when framed through a relay). */
  port: number
  /** Where the iframe loads from, e.g. `http://127.0.0.1:52011` (the relay's origin in relay mode). */
  origin: string
  /** First path to open (with query and hash). */
  path: string
  url: string
  console_errors: number
  /** Whose page it is. Missing from a server whose agent shares the human's page. */
  audience?: 'human' | 'agent'
  /** What the agent opened here and still uses, or null (see `listAgentPages`). */
  agent_page?: PreviewTarget | null
  /** Changes when the agent's page must be loaded anew: it no longer answered. */
  agent_load?: number
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host) || /^127\.\d+\.\d+\.\d+$/.test(host)
}

/**
 * True when the backend runs on this computer, so its preview listeners are
 * reachable. Never in the phone app (no server runs on a phone), nor on an
 * account bridge (a loopback address that relays to another computer).
 */
export function isLocalBackend(): boolean {
  if (typeof window === 'undefined') return false
  if (isMobileApp(getPlatform())) return false
  try {
    const base = new URL(apiBaseUrl(), window.location.href)
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return false
    return isLoopbackHost(base.hostname) && !isAccountBridgeUrl(base.href)
  } catch {
    return false
  }
}

/**
 * How this client reaches preview listeners: `direct` when the backend is on
 * this computer, `relay` through the native shell's loopback relay, or
 * `unavailable` (a browser on another device).
 */
export type PreviewMode = 'direct' | 'relay' | 'unavailable'

export function previewMode(): PreviewMode {
  if (isLocalBackend()) return 'direct'
  return getPlatform().isTauri ? 'relay' : 'unavailable'
}

/**
 * Whether this window can keep the agent's local pages loaded out of sight
 * (`PreviewKeepAlive`): not phone-sized, and it reaches preview listeners.
 */
export function canLoadAgentPages(): boolean {
  if (typeof window === 'undefined' || previewMode() === 'unavailable') return false
  try {
    return !window.matchMedia(MOBILE_QUERY).matches
  } catch {
    return true
  }
}

export function previewsAvailable(): boolean {
  return previewMode() !== 'unavailable'
}

interface RelayInfo {
  port: number
  origin: string
}

/** Start (or reuse) the native relay for a preview; the shell holds the server URL and key. */
async function openRelay(info: PreviewInfo): Promise<RelayInfo> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<RelayInfo>('preview_relay_open', { previewId: info.id, port: info.port })
}

export function previewTargetKey(target: PreviewTarget): string {
  if (target.kind === 'file') return `file:${target.path}`
  try {
    const u = new URL(target.url.includes('://') ? target.url : `http://${target.url}`)
    return `url:${u.protocol}//${u.host}`
  } catch {
    return `url:${target.url}`
  }
}

const PORT_KEY = 'oa-preview-port:'
const RECENT_URLS_KEY = 'oa-preview-recent-urls:'
const MAX_RECENT_URLS = 8

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function preferredPort(workspace: string, target: PreviewTarget): number | undefined {
  const key = target.kind === 'file' ? 'files' : previewTargetKey(target)
  const raw = storage()?.getItem(`${PORT_KEY}${workspace}|${key}`)
  const port = raw ? Number.parseInt(raw, 10) : Number.NaN
  return Number.isInteger(port) && port > 1024 && port < 65536 ? port : undefined
}

function rememberPort(workspace: string, target: PreviewTarget, port: number): void {
  const key = target.kind === 'file' ? 'files' : previewTargetKey(target)
  storage()?.setItem(`${PORT_KEY}${workspace}|${key}`, String(port))
}

/**
 * The addresses previewed last in `workspace` on this device, newest first:
 * URLs (with their scheme) and workspace-relative HTML files.
 */
export function recentPreviewUrls(workspace: string): string[] {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(`${RECENT_URLS_KEY}${workspace}`) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((url): url is string => typeof url === 'string').slice(0, MAX_RECENT_URLS) : []
  } catch {
    return []
  }
}

/** Put `url` first among the workspace's recent addresses (the address bar suggests them). */
export function addRecentPreviewUrl(workspace: string, url: string): void {
  const full = url.includes('://') ? url : `http://${url}`
  putRecent(workspace, full)
}

/** Put the workspace file `path` first among the recent addresses. */
export function addRecentPreviewFile(workspace: string, path: string): void {
  putRecent(workspace, path.replace(/^\.?\//, ''))
}

function putRecent(workspace: string, address: string): void {
  const next = [address, ...recentPreviewUrls(workspace).filter((item) => item !== address)].slice(0, MAX_RECENT_URLS)
  storage()?.setItem(`${RECENT_URLS_KEY}${workspace}`, JSON.stringify(next))
}

/**
 * Start (or reuse) the human's preview for `target`. Reuses the port this target had
 * last time when it is free, so the page keeps its cookies and storage.
 * In relay mode the returned `origin` and `url` point at the relay.
 */
export async function openPreview(workspace: string, target: PreviewTarget): Promise<PreviewInfo> {
  const body: Record<string, unknown> = { workspace }
  if (target.kind === 'url') body.url = target.url
  else body.path = target.path
  const port = preferredPort(workspace, target)
  if (port) body.preferred_port = port
  const res = await fetch(`${apiBaseUrl()}/preview?for=human`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'openPreview')
  const info = (await res.json()) as PreviewInfo
  rememberPort(workspace, target, info.port)
  if (target.kind === 'url') addRecentPreviewUrl(workspace, target.url)
  else addRecentPreviewFile(workspace, target.path)
  return reachable(info)
}

/** `info` at an address this device can load: the relay's in relay mode. */
async function reachable(info: PreviewInfo): Promise<PreviewInfo> {
  if (previewMode() !== 'relay') return info
  const relay = await openRelay(info)
  return { ...info, origin: relay.origin, url: `${relay.origin}${info.path}` }
}

/**
 * Close a preview's listener (its tab closed, or shows another page). A server
 * whose agent shares the human's page keeps it while the agent uses it
 * (`keep_agent_page`), and so does this device's relay to it.
 */
export async function closePreview(id: string): Promise<void> {
  const res = await fetch(`${apiBaseUrl()}/preview/${encodeURIComponent(id)}?keep_agent_page=1`, { method: 'DELETE' })
  if (!res.ok && res.status !== 404) await parseDetailOrThrow(res, 'closePreview')
  if (res.status === 200) {
    const body = (await res.json().catch(() => ({}))) as { kept?: boolean }
    if (body.kept) return
  }
  if (previewMode() === 'relay') {
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('preview_relay_close', { previewId: id }))
      .catch(() => {})
  }
}

/** A page the agent opened and still uses. */
export interface AgentPage {
  previewId: string
  /** Where this device loads it from. */
  src: string
  target: PreviewTarget
  /** Another value loads the page anew (`PreviewInfo.agent_load`). */
  load: number
  /** The human's Preview tab may show the same page (a server from before the two were apart). */
  shared: boolean
}

function isPreviewTarget(v: unknown): v is PreviewTarget {
  if (typeof v !== 'object' || v === null) return false
  const t = v as Record<string, unknown>
  return (t.kind === 'url' && typeof t.url === 'string') || (t.kind === 'file' && typeof t.path === 'string')
}

/**
 * The pages the agent wants loaded, whatever session opened them: the server
 * lists them, so a window keeps them driveable while the session is not on
 * screen. A page this device cannot load is left out.
 */
export async function listAgentPages(): Promise<AgentPage[]> {
  const res = await fetch(`${apiBaseUrl()}/preview`)
  if (!res.ok) await parseDetailOrThrow(res, 'listAgentPages')
  const body = (await res.json()) as { previews?: unknown }
  if (!Array.isArray(body.previews)) return []
  const pages = (body.previews as PreviewInfo[]).map(async (info): Promise<AgentPage | null> => {
    const target = info.agent_page
    if (!isPreviewTarget(target)) return null
    try {
      // An older server lists no path: opening the page again answers with it.
      const { id, url } = info.audience ? await reachable(info) : await openPreview(info.workspace, target)
      return { previewId: id, src: url, target, load: info.agent_load ?? 0, shared: !info.audience }
    } catch {
      return null
    }
  })
  return (await Promise.all(pages)).filter((page) => page !== null)
}

/** A workspace HTML page (`GET /api/preview/pages`). */
export interface WorkspacePage {
  path: string
  mtime: number
}

/**
 * The workspace's HTML pages, most recently changed first, ignored folders
 * such as `.agents/plans/` included (the file listing leaves big ones out).
 */
export async function listWorkspacePages(workspace: string, signal?: AbortSignal): Promise<{ pages: WorkspacePage[]; truncated: boolean }> {
  const res = await fetch(`${apiBaseUrl()}/preview/pages?workspace=${encodeURIComponent(workspace)}`, { signal })
  if (!res.ok) await parseDetailOrThrow(res, 'listWorkspacePages')
  return (await res.json()) as { pages: WorkspacePage[]; truncated: boolean }
}
