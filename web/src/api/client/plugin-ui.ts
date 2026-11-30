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
}

export interface PluginContribution {
  plugin: string
  description: string | null
  commands: PluginCommandContribution[]
  panels: PluginPanelContribution[]
  /** The plugin has a settings page. */
  settings: boolean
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
