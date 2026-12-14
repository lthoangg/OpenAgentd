/**
 * TanStack Query hooks for agent profiles (`/agent-profiles`): one
 * workspace's list, and saving or deleting a profile's file; and which
 * profile a name means in that list. The server lists every profile it
 * found, the ones another hides included; a session starts as the nearest:
 * a workspace's beats a global one, and a global one beats a plugin's.
 *
 * A change refetches every workspace's list (a global profile shows in all
 * of them) and the agent registry, which the new-session screen reads.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { deleteAgentProfile, listAgentProfiles, saveAgentProfile } from '@/api/client'
import type { AgentProfile, AgentProfileSource } from '@/api/types'
import { queryKeys } from './keys'

export function useAgentProfilesQuery(workspace: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: queryKeys.agentProfiles(workspace),
    queryFn: () => listAgentProfiles(workspace),
    staleTime: 10_000,
    enabled,
  })
}

function useRefreshProfiles() {
  const client = useQueryClient()
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.agentProfiles() })
    void client.invalidateQueries({ queryKey: queryKeys.agents(), predicate: (q) => q.queryKey[1] !== 'settings' })
  }
}

export function useSaveAgentProfileMutation() {
  const refresh = useRefreshProfiles()
  return useMutation({
    mutationFn: saveAgentProfile,
    onSuccess: refresh,
  })
}

export function useDeleteAgentProfileMutation() {
  const refresh = useRefreshProfiles()
  return useMutation({
    mutationFn: deleteAgentProfile,
    onSuccess: refresh,
  })
}

const NEARNESS: Record<AgentProfileSource, number> = { project: 0, global: 1, plugin: 2 }

/** The profiles a session can start as, one per name, in the server's order. */
export function effectiveProfiles(profiles: readonly AgentProfile[]): AgentProfile[] {
  const nearest = new Map<string, AgentProfile>()
  for (const profile of profiles) {
    const seen = nearest.get(profile.name)
    if (!seen || NEARNESS[profile.source] < NEARNESS[seen.source]) nearest.set(profile.name, profile)
  }
  return profiles.filter((profile) => nearest.get(profile.name) === profile)
}

/** The profile a session starts as when none is picked: the default, else the first. */
export function defaultProfile(profiles: readonly AgentProfile[]): AgentProfile | undefined {
  return profiles.find((profile) => profile.is_default) ?? profiles[0]
}

/**
 * The profile name a session's header shows beside its title: the profile it
 * runs as when that is not the default one, else nothing. A delegated
 * session is titled `<profile>#n`, which already says it. Until the list is
 * loaded the default is taken to be `openagentd`, so the default's name never
 * flashes in.
 */
export function headerProfileName(
  name: string | null | undefined,
  sessionTitle: string | null | undefined,
  profiles: readonly AgentProfile[] | undefined,
): string | null {
  if (!name) return null
  const fallback = profiles ? defaultProfile(effectiveProfiles(profiles))?.name : undefined
  if (name === (fallback ?? 'openagentd')) return null
  if (sessionTitle?.startsWith(`${name}#`)) return null
  return name
}
