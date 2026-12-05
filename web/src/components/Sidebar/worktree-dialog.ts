import type { WorktreeInfo } from '@/api/types'
import { renameWorktree } from '@/api/client'

export function prepareWorktreeRename(
  target: WorktreeInfo | null,
  title: string,
): { directory: string; title: string } | null {
  if (!target) return null
  const trimmed = title.trim()
  if (!trimmed) return null
  return {
    directory: target.directory,
    title: trimmed,
  }
}

export async function submitWorktreeRename(options: {
  target: WorktreeInfo | null
  title: string
  refreshWorkspaceTree: () => Promise<void>
  renameWorktreeFn?: typeof renameWorktree
}): Promise<boolean> {
  const rename = prepareWorktreeRename(options.target, options.title)
  if (!rename) return false
  await (options.renameWorktreeFn ?? renameWorktree)(rename.directory, rename.title)
  await options.refreshWorkspaceTree()
  return true
}
