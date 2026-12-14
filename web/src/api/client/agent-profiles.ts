/**
 * OpenAgentd API client — agent profiles: the Markdown files that say how an
 * agent runs (`/agent-profiles`). A list is one workspace's view: its own
 * profiles, then the global ones and the plugins', the nearest winning.
 */

import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'
import type { AgentProfile, AgentProfileSaveBody, AgentProfileScope, AgentProfilesResponse } from '../types'

export async function listAgentProfiles(workspace?: string | null): Promise<AgentProfilesResponse> {
  const params = new URLSearchParams()
  if (workspace) params.set('workspace', workspace)
  const query = params.toString()
  const res = await fetch(`${apiBaseUrl()}/agent-profiles${query ? `?${query}` : ''}`)
  if (!res.ok) await parseDetailOrThrow(res, 'GET /agent-profiles')
  return res.json()
}

/** Writes the profile's file and returns it as the server now reads it. */
export async function saveAgentProfile(body: AgentProfileSaveBody): Promise<AgentProfile> {
  const res = await fetch(`${apiBaseUrl()}/agent-profiles`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /agent-profiles')
  return res.json()
}

export async function deleteAgentProfile(target: { scope: AgentProfileScope; workspace?: string; name: string }): Promise<void> {
  const params = new URLSearchParams({ scope: target.scope })
  if (target.workspace) params.set('workspace', target.workspace)
  params.set('name', target.name)
  const res = await fetch(`${apiBaseUrl()}/agent-profiles?${params}`, { method: 'DELETE' })
  if (!res.ok) await parseDetailOrThrow(res, 'DELETE /agent-profiles')
}
