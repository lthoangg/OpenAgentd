/**
 * OpenAgentd API client — misc endpoints: health, agent status, URL helpers.
 */

import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'
import { listSessionAgents } from './agent'
import type {
  AgentRegistryResponse,
  AgentStatusResponse,
} from '../types'

export interface HealthResponse {
  status: string
  version: string
  /** Server features a client may rely on; a server from before one was added does not list it. */
  capabilities?: string[]
}

/**
 * How long a health check waits. A server (or an account bridge whose relay
 * link is down) that never answers must fail the check, so the connection
 * banner shows instead of the dot staying green on a hung request.
 */
export const HEALTH_TIMEOUT_MS = 5_000

/** `health` with its own timeout (the seam tests use; `useQuery` passes a context, so `health` takes no argument). */
export async function healthWithin(timeoutMs: number): Promise<HealthResponse> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${apiBaseUrl()}/health/ready`, { signal: controller.signal })
    if (!res.ok) await parseDetailOrThrow(res, 'health')
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

export function health(): Promise<HealthResponse> {
  return healthWithin(HEALTH_TIMEOUT_MS)
}

// ── Plugins (v3 only: `capabilities` includes "api.plugins") ────────────────

export interface PluginsResponse {
  /** The plugin directories. */
  dirs: string[]
  /** Plugin bundles (folders with a manifest). */
  bundles: PluginBundle[]
}

/**
 * Where a bundle is in its life. `failed` and `blocked` give their reason in
 * `errors`; `disabled` is the bundle's own switch being off.
 */
export type PluginBundleState = 'running' | 'failed' | 'blocked' | 'stopped' | 'pending' | 'disabled'

export interface PluginBundleSkill {
  /** `<bundle>/<skill>`. */
  name: string
  description: string
}

export interface PluginBundleMcpServer {
  /** `<bundle>/<server>`: the name Settings → Connectors lists it under. */
  name: string
  transport: 'stdio' | 'http' | 'sse'
  /** stdio: the program to run. Null for http. */
  command: string | null
  /** stdio: its arguments. Empty for http. */
  args: string[]
  /** http or sse: the address. Null for stdio. */
  url: string | null
}

export interface PluginBundleTool {
  /** `<bundle>/<tool>`; the agent calls it with the `mcp` tool (server `<bundle>`, tool `<tool>`). */
  name: string
  description: string
  /** The tool only reads; it changes nothing. */
  read_only: boolean
}

/** What a bundle's code may do beyond reading its own files and writing its data folder. */
export interface PluginBundlePermissions {
  /** Hosts it may reach (`*.example.com` includes subdomains), `true` for any host, `false` for none. */
  net: string[] | boolean
  /** May open a local listening port. */
  listen: boolean
  /** More folders it may read and write. */
  fs: string[]
  /** Commands it may run, by bare name. */
  subprocess: string[]
  /** Names of the environment variables it may read. */
  env: string[]
  /** Files in the calling session's workspace: `"read"`, `"write"`, or `false`. */
  workspace?: 'read' | 'write' | false
  /** Providers whose saved key or sign-in it may read. */
  credentials?: string[]
}

/** A plugin bundle: a folder with a manifest that adds skills, MCP servers and tools. */
export interface PluginBundle {
  name: string
  version: string | null
  description: string | null
  /** The bundle's folder. */
  path: string
  /** Its folder is a link: removing it removes only the link (absent on older servers). */
  link?: boolean
  enabled: boolean
  state: PluginBundleState
  /** Why it failed to load or start. */
  errors: string[]
  /** Problems that did not stop it. */
  warnings: string[]
  skills: PluginBundleSkill[]
  mcp_servers: PluginBundleMcpServer[]
  tools: PluginBundleTool[]
  /** Names of the agent profiles it adds (absent on older servers). */
  agents?: string[]
  /** Null when the bundle has no code. */
  permissions: PluginBundlePermissions | null
  has_code: boolean
  /** The plugin API its manifest declares (absent on older servers). */
  api?: number
  /** What it adds to the app's UI (absent on older servers). */
  contributes?: { commands: number; panels: number; settings: boolean }
}

/**
 * A plugin's name as the marketplace lists it: lowercase letters, digits and
 * hyphens, starting with a letter, at most 40 characters (the server's
 * `marketplace::valid_id`). A link naming anything else is refused.
 */
export function isPluginId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value)
}

/** A plugin in the marketplace, pinned to a commit and a fingerprint of its files. */
export interface MarketplacePlugin {
  /** The plugin's manifest name. */
  id: string
  name: string
  description: string
  category: string
  author: string | null
  homepage: string | null
  /** The git URL it is fetched from. */
  source: string
  path: string | null
  rev: string
  sha256: string
  installs: number | null
  /** `agentd plugin add …` with both pins: what Add puts in a new session. */
  install_command: string
  /** A plugin of this name is in a plugin folder. */
  installed: boolean
  /** What it adds, counted by the marketplace from its files; missing on older lists. */
  adds?: MarketplacePluginAdds | null
}

export interface MarketplacePluginAdds {
  commands?: number
  panels?: number
  statusItems?: number
  keybindings?: number
  themes?: number
  tools?: number
  skills?: number
  mcpServers?: number
  settings?: boolean
  /** Names of the permissions it asks for ("net", "workspace"). */
  permissions: string[]
}

export interface PluginMarketplace {
  /** `none`: no list (offline and never fetched, or the marketplace is off). */
  source: 'cloud' | 'cache' | 'none'
  plugins: MarketplacePlugin[]
}

/** The marketplace's plugins; `refresh` fetches the list now instead of within 15 minutes. */
export async function getPluginMarketplace(refresh = false): Promise<PluginMarketplace> {
  const res = await fetch(`${apiBaseUrl()}/plugins/marketplace${refresh ? '?refresh=1' : ''}`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /plugins/marketplace')
  return res.json()
}

export async function listPlugins(): Promise<PluginsResponse> {
  const res = await fetch(`${apiBaseUrl()}/plugins`)
  if (!res.ok) await parseDetailOrThrow(res, 'listPlugins')
  return res.json()
}

/**
 * Rescans the plugin folders and restarts the bundles that changed. Answers with
 * the list, as `listPlugins` does.
 */
export async function reloadPlugins(): Promise<PluginsResponse> {
  const res = await fetch(`${apiBaseUrl()}/plugins/reload`, { method: 'POST' })
  if (!res.ok) await parseDetailOrThrow(res, 'reloadPlugins')
  return res.json()
}

/** Turns a bundle on or off. Answers with the bundle as it is now. */
export async function setPluginBundleEnabled(name: string, enabled: boolean): Promise<PluginBundle> {
  const res = await fetch(`${apiBaseUrl()}/plugins/bundles/${encodeURIComponent(name)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `PUT /plugins/bundles/${name}`)
  return res.json()
}

/**
 * Removes an installed plugin (v3 `api.plugin_install`): its folder, or only
 * the link when it is one. Its data folder stays.
 */
export async function removePluginBundle(name: string): Promise<void> {
  const res = await fetch(`${apiBaseUrl()}/plugins/bundles/${encodeURIComponent(name)}`, { method: 'DELETE' })
  if (!res.ok) await parseDetailOrThrow(res, `DELETE /plugins/bundles/${name}`)
}

// ── Agent status derived from /agent/agents ─────────────────────────────────
//
// There is no separate status endpoint: this is a projection of
// `GET /agent/agents`. It goes through `listSessionAgents` rather than fetching
// directly so the session store's call shares one round trip with the header's
// TanStack query (see the coalescing note in `client/agent.ts`).
//
// `/agent/agents` carries no per-agent run state, so `state` is always 'idle'
// here; live working/idle transitions come from the SSE `agent_status` events.

export function shapeAgentStatus(data: AgentRegistryResponse): AgentStatusResponse | null {
  const agents = data.agents ?? []
  const agent = agents[0]
  if (!agent) return null
  return {
    lead: { name: agent.name, model: agent.model ?? '', state: 'idle' },
    members: [],
  }
}

export async function agentStatus(workspace?: string | null, sessionId?: string | null): Promise<AgentStatusResponse | null> {
  if (!workspace) return null
  try {
    return shapeAgentStatus(await listSessionAgents(workspace, sessionId))
  } catch {
    // Soft failure: callers treat null as "agent mode unavailable".
    return null
  }
}
