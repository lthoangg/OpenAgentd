import { useQuery } from '@tanstack/react-query'
import { getCodingWorkspaceTree } from '@/api/client'
import { queryKeys } from '@/queries'

/** True when the workspace tree marks this folder (or worktree) as gone. */
export function useFolderMissing(workspace: string | null): boolean {
  const { data } = useQuery({
    queryKey: queryKeys.coding.tree(),
    queryFn: getCodingWorkspaceTree,
    enabled: Boolean(workspace),
    staleTime: 30_000,
  })
  if (!workspace || !data) return false
  return data.repositories.some((repo) => (
    (repo.path === workspace && repo.missing === true)
    || repo.worktrees.some((tree) => tree.path === workspace && tree.missing === true)
  ))
}
