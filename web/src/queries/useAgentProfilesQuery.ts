/**
 * TanStack Query hooks for agent profile files (`/agent-profiles`):
 * one workspace's list, one file's text, and saving, starting or deleting a
 * file. A change refetches every list (a global file shows in all of them)
 * and that file's text.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createAgentFile,
  deleteAgentFile,
  getAgentFile,
  listAgentProfiles,
  putAgentFile,
  type AgentFileRef,
} from '@/api/client'
import { queryKeys } from './keys'

export function useAgentProfilesQuery(workspace: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.agentProfiles.list(workspace),
    queryFn: () => listAgentProfiles(workspace),
    staleTime: 5_000,
  })
}

export function useAgentFileQuery(ref: AgentFileRef | null) {
  return useQuery({
    queryKey: queryKeys.agentProfiles.file(ref),
    queryFn: () => getAgentFile(ref as AgentFileRef),
    enabled: ref !== null,
    staleTime: 5_000,
  })
}

function useRefresh() {
  const client = useQueryClient()
  return () => client.invalidateQueries({ queryKey: queryKeys.agentProfiles.all() })
}

export function useSaveAgentFileMutation() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: ({ ref, content, ifMatch }: { ref: AgentFileRef; content: string; ifMatch: string }) => putAgentFile(ref, content, ifMatch),
    onSuccess: refresh,
  })
}

export function useCreateAgentFileMutation() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: ({ name, place, workspace }: { name: string; place: 'global' | 'project'; workspace?: string | null }) => createAgentFile(name, place, workspace),
    onSuccess: refresh,
  })
}

export function useDeleteAgentFileMutation() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: ({ ref, ifMatch }: { ref: AgentFileRef; ifMatch: string }) => deleteAgentFile(ref, ifMatch),
    onSuccess: refresh,
  })
}
