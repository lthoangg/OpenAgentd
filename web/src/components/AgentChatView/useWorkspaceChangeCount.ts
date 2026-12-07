/**
 * How many files differ from the last commit in the chat's workspace: the
 * Changes tab's own query (``git-diff/files``), read while the canvas is
 * closed too, so the header's "3 changed" and the canvas button's count say
 * what Changes lists. Asking for it makes the server watch the workspace,
 * whose file events refresh it; a turn that ends refreshes it as well, so the
 * count is right the moment the agent stops (the run's ``turn_ended``, read
 * in the cache bridge). ``null`` outside a git repository and in Chat.
 */
import { useQuery } from '@tanstack/react-query'

import { getCodingWorkspaceStatus } from '@/api/client'
import { queryKeys } from '@/queries/keys'
import { WORKSPACE_DIFF_STALE_MS, workspaceChangesQueryOptions } from '@/queries/workspace-git'

export function useWorkspaceChangeCount(workspace: string | null, isChat: boolean): number | null {
  const enabled = Boolean(workspace) && !isChat
  const status = useQuery({
    queryKey: queryKeys.coding.status(workspace ?? ''),
    queryFn: ({ signal }) => getCodingWorkspaceStatus(workspace!, signal),
    enabled,
  })
  const isGit = status.data?.is_git_repo === true
  const changes = useQuery({
    ...workspaceChangesQueryOptions(workspace ?? ''),
    enabled: enabled && isGit,
    staleTime: WORKSPACE_DIFF_STALE_MS,
  })

  if (!enabled || !isGit || !changes.data?.is_git_repo) return null
  return changes.data.total ?? changes.data.files.length
}
