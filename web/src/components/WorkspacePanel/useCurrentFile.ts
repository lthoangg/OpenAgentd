/**
 * A file tab's file as it is on disk now. The workspace listing leaves some
 * files out (a big gitignored folder, such as a plan's mockups), and its
 * entry is then the one the tab opened with: each time the listing is read
 * again, such a file is asked for by itself, so it too follows a change.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { statCodingWorkspaceFile } from '@/api/client'
import type { WorkspaceFileInfo } from '@/api/types'
import { queryKeys } from '@/queries/keys'

export function useCurrentFile(workspace: string, file: WorkspaceFileInfo, { listed, listingAt }: {
  listed: boolean
  /** When the listing was last read. */
  listingAt: number
}): WorkspaceFileInfo {
  const ask = !listed && listingAt > 0 && file.deleted !== true
  const { data } = useQuery({
    queryKey: queryKeys.coding.fileStat(workspace, file.path, listingAt),
    queryFn: () => statCodingWorkspaceFile(workspace, file.path),
    enabled: ask,
    staleTime: Infinity,
    gcTime: 0,
    placeholderData: keepPreviousData,
  })
  if (!ask || data === undefined) return file
  return data ?? { ...file, size: 0, deleted: true }
}
