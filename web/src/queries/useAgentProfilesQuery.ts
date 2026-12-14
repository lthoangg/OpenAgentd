/**
 * TanStack Query hooks for agent profiles (`/agent-profiles`): one
 * workspace's list, and saving or deleting a profile's file.
 *
 * A change refetches every workspace's list (a global profile shows in all
 * of them) and the agent registry, which the new-session screen reads.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { deleteAgentProfile, listAgentProfiles, saveAgentProfile } from '@/api/client'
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
