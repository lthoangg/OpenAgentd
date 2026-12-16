/**
 * What plugin folders add to the app (plugin API 1): palette commands, dock
 * panels and settings pages, declared in their `plugin.json`.
 */

import { apiBaseUrl, apiUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'

export interface PluginCommandContribution {
  id: string
  title: string
  keywords: string[]
}

export interface PluginPanelContribution {
  id: string
  title: string
  /** A Lucide icon name (kebab case), or null for the generic one. */
  icon: string | null
  /** `"dock"` (default) or `"page"` (full workspace view, API v2). */
  placement?: 'dock' | 'page'
}

export interface PluginStatusItemContribution {
  id: string
  title: string
  icon: string | null
  command: string | null
  panel: string | null
  /** Live label pushed via `ui.setStatus`, or null to show `title`. */
  label: string | null
  /** Semantic tone (`ok`, `warn`, `error`, `info`, or null). */
  tone: string | null
  tooltip: string | null
}

export interface PluginThemeGradientComponent {
  enabled?: boolean
  customStops?: [number, number, number][] | null
  customName?: string | null
}

export interface PluginThemeSpec {
  appearance?: 'light' | 'dark' | null
  themeId?: string
  themeLabel?: string
  tokens?: Record<string, string>
  gradient?: {
    enabled: boolean
    paletteName?: string
    stops: [number, number, number][]
    angles?: { base: number; bar: number; side: number; panel: number }
    intensity?: number
    seamless?: boolean
    syntaxMode?: 'semantic' | 'palette'
    breathe?: {
      enabled: boolean
      wave?: boolean
      pulse?: boolean
      shimmer?: boolean
      morph?: boolean
      speedPct?: number
      morphPool?: Array<{ name?: string; stops: [number, number, number][] }>
    }
    components?: Record<string, PluginThemeGradientComponent>
  }
  shortcuts?: Record<string, string>
}

export interface PluginContribution {
  plugin: string
  description: string | null
  commands: PluginCommandContribution[]
  panels: PluginPanelContribution[]
  /** The plugin has a JSON Schema settings page. */
  settings: boolean
  /** The plugin has a custom sandboxed HTML settings page (API v2). */
  settings_page?: boolean
  /** Status chips contributed to the workspace header (API v2). */
  status_items?: PluginStatusItemContribution[]
  /** Live declarative theme & gradient overlay pushed via `ui.setTheme`. */
  theme?: PluginThemeSpec | null
}

export interface PluginContributionsResponse {
  /** The plugin API the server implements. */
  api: number
  plugins: PluginContribution[]
}

/** What a command asks the app to do once it returns, in order. */
export type PluginCommandAction =
  | { type: 'toast'; message: string; kind: 'info' | 'success' | 'error' }
  | { type: 'open_panel'; panel: string }
  | { type: 'compose_message'; text: string }

export interface PluginCommandResult {
  result: unknown
  actions: PluginCommandAction[]
}

/** One setting as the schema declares it; the app draws a field for each. */
export interface PluginSettingProperty {
  type: 'string' | 'number' | 'integer' | 'boolean'
  title?: string
  description?: string
  default?: string | number | boolean
  enum?: string[]
  /** `secret`: write-only; the app only learns whether it is set. */
  format?: 'secret'
}

export interface PluginSettingsSchema {
  type: 'object'
  properties: Record<string, PluginSettingProperty>
}

export type PluginSettingValue = string | number | boolean

export interface PluginSettingsResponse {
  schema: PluginSettingsSchema
  /** Saved values, secrets left out. */
  values: Record<string, PluginSettingValue>
  /** For each secret: whether one is saved. */
  secrets: Record<string, boolean>
}

const bundle = (name: string) => `${apiBaseUrl()}/plugins/bundles/${encodeURIComponent(name)}`

export async function listPluginContributions(): Promise<PluginContributionsResponse> {
  const res = await fetch(`${apiBaseUrl()}/plugins/contributions`)
  if (!res.ok) await parseDetailOrThrow(res, 'listPluginContributions')
  return res.json()
}

export async function runPluginCommand(
  plugin: string,
  command: string,
  context: { workspace?: string | null; session_id?: string | null },
): Promise<PluginCommandResult> {
  const res = await fetch(`${bundle(plugin)}/commands/${encodeURIComponent(command)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(context),
  })
  if (!res.ok) await parseDetailOrThrow(res, `POST /plugins/bundles/${plugin}/commands/${command}`)
  return res.json()
}

/** A single-use address for a panel's page; `head` is the host's scripts for it. */
export async function issuePluginPanelFrameUrl(plugin: string, panel: string, head: string): Promise<string> {
  const res = await fetch(`${bundle(plugin)}/panels/${encodeURIComponent(panel)}/frame`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ head }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `POST /plugins/bundles/${plugin}/panels/${panel}/frame`)
  const { ticket } = (await res.json()) as { ticket: string }
  return apiUrl(`/mcp/app-frames/${encodeURIComponent(ticket)}`)
}

/** A single-use address for a plugin's custom HTML settings page (API v2). */
export async function issuePluginSettingsFrameUrl(plugin: string, head: string): Promise<string> {
  const res = await fetch(`${bundle(plugin)}/settings/frame`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ head }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `POST /plugins/bundles/${plugin}/settings/frame`)
  const { ticket } = (await res.json()) as { ticket: string }
  return apiUrl(`/mcp/app-frames/${encodeURIComponent(ticket)}`)
}

/** A panel calling one of its own plugin's tools. Answers an MCP `CallToolResult`. */
export async function callPluginPanelTool(plugin: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${bundle(plugin)}/tools/${encodeURIComponent(tool)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ arguments: args }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `POST /plugins/bundles/${plugin}/tools/${tool}`)
  const { result } = (await res.json()) as { result: unknown }
  return result
}

export async function getPluginSettings(plugin: string): Promise<PluginSettingsResponse> {
  const res = await fetch(`${bundle(plugin)}/settings`)
  if (!res.ok) await parseDetailOrThrow(res, `GET /plugins/bundles/${plugin}/settings`)
  return res.json()
}

/** A key left out keeps its value (a secret need not be sent again); `null` clears it. */
export async function savePluginSettings(
  plugin: string,
  values: Record<string, PluginSettingValue | null>,
): Promise<PluginSettingsResponse> {
  const res = await fetch(`${bundle(plugin)}/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ values }),
  })
  if (!res.ok) await parseDetailOrThrow(res, `PUT /plugins/bundles/${plugin}/settings`)
  return res.json()
}
