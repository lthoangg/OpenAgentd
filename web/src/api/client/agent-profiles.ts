/**
 * OpenAgentd API client — agent profile files (`/agent-profiles`), for
 * Settings → Agents: the list, and one file's text to read, save, start or
 * delete. A file is named by its place and file name, never a path.
 */

import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'

export type AgentPlace = 'project' | 'global' | 'plugin'

/** Which file: its folder, and the file name in it. */
export type AgentFileRef = {
  place: AgentPlace
  file: string
  /** The workspace of a project file. */
  workspace?: string | null
  /** The plugin of a plugin file. */
  plugin?: string | null
}

export type AgentProfileRow = {
  name: string
  description: string
  place: AgentPlace
  plugin: string | null
  file: string
  /** As people write it, `~/…`. */
  path: string
  model: string
  thinking_level: string | null
  is_default: boolean
  user_invocable: boolean
  model_invocable: boolean
  /** What in the file this app ignores, one line each. */
  warnings: string[]
  /** False when a nearer file of the same name hides it. */
  in_use: boolean
}

export type SkippedAgentFile = {
  place: AgentPlace
  plugin: string | null
  file: string
  path: string
  /** Why it does not load. */
  reason: string
}

export type AgentProfilesResponse = {
  profiles: AgentProfileRow[]
  skipped: SkippedAgentFile[]
}

export type AgentFileText = {
  file: string
  path: string
  content: string
  etag: string
  read_only: boolean
}

function fileQuery(ref: AgentFileRef): string {
  const params = new URLSearchParams({ place: ref.place, file: ref.file })
  if (ref.workspace) params.set('workspace', ref.workspace)
  if (ref.plugin) params.set('plugin', ref.plugin)
  return params.toString()
}

export async function listAgentProfiles(workspace?: string | null): Promise<AgentProfilesResponse> {
  const query = workspace ? `?${new URLSearchParams({ workspace })}` : ''
  const res = await fetch(`${apiBaseUrl()}/agent-profiles${query}`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /agent-profiles')
  return res.json()
}

export async function getAgentFile(ref: AgentFileRef): Promise<AgentFileText> {
  const res = await fetch(`${apiBaseUrl()}/agent-profiles/file?${fileQuery(ref)}`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /agent-profiles/file')
  return res.json()
}

/** Save the text; `ifMatch` is the etag it was read with (a 412 means it changed since). */
export async function putAgentFile(ref: AgentFileRef, content: string, ifMatch: string): Promise<AgentFileText> {
  const res = await fetch(`${apiBaseUrl()}/agent-profiles/file?${fileQuery(ref)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'If-Match': ifMatch },
    body: JSON.stringify({ content }),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /agent-profiles/file')
  return res.json()
}

/** Start `<name>.md` from the template, globally or in a workspace. */
export async function createAgentFile(name: string, place: 'global' | 'project', workspace?: string | null): Promise<AgentFileText> {
  const res = await fetch(`${apiBaseUrl()}/agent-profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, place, workspace: place === 'project' ? workspace : undefined }),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'POST /agent-profiles')
  return res.json()
}

export async function deleteAgentFile(ref: AgentFileRef, ifMatch: string): Promise<void> {
  const res = await fetch(`${apiBaseUrl()}/agent-profiles/file?${fileQuery(ref)}`, {
    method: 'DELETE',
    headers: { 'If-Match': ifMatch },
  })
  if (!res.ok) await parseDetailOrThrow(res, 'DELETE /agent-profiles/file')
}
