/**
 * File → Open Recent and the Dock menu's workspaces (desktop app).
 *
 * The shell draws the menus and this page owns the list: it reports the
 * sidebar's workspaces when they change and when the window takes focus (the
 * menus are shared by every window), and opens the one the shell sends back.
 * Loaded only by the desktop app (``useDesktopCommands``).
 */
import { QueryObserver } from '@tanstack/react-query'
import type { AnyRouter } from '@tanstack/react-router'
import { getCodingWorkspaceTree } from '@/api/client'
import type { CodingWorkspaceTreeResponse } from '@/api/types'
import { startNewSession } from '@/lib/new-session'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries/keys'
import { useToastStore } from '@/stores/useToastStore'
import { sameWorkspacePath, workspaceLabel } from '@/utils/workspace'

/** As many as the shell shows (``recent_workspaces.rs``). */
const MAX_RECENT = 8
const TREE = { queryKey: queryKeys.coding.tree(), queryFn: getCodingWorkspaceTree }

export interface RecentWorkspace {
  name: string
  path: string
}

/** The sidebar's workspaces, last used first, without Chat and folders that are gone. */
export function recentWorkspaces(tree: CodingWorkspaceTreeResponse): RecentWorkspace[] {
  // Same-format UTC stamps: compared as they are, not by the reader's locale.
  const used = (repo: { last_activity_at?: string | null }) => repo.last_activity_at ?? ''
  return tree.repositories
    .filter((repo) => !repo.missing && !sameWorkspacePath(repo.path, tree.chat?.path))
    .sort((a, b) => (used(a) === used(b) ? 0 : used(a) < used(b) ? 1 : -1))
    .slice(0, MAX_RECENT)
    .map((repo) => ({ name: workspaceLabel(repo.path), path: repo.path }))
}

/** Keeps the shell's list current until the returned function is called. */
export function reportRecentWorkspaces(): () => void {
  let reported = ''
  const report = (always: boolean) => {
    const tree = queryClient.getQueryData<CodingWorkspaceTreeResponse>(TREE.queryKey)
    if (!tree) return
    const workspaces = recentWorkspaces(tree)
    const next = JSON.stringify(workspaces)
    if (!always && next === reported) return
    reported = next
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('set_recent_workspaces', { workspaces }))
      .catch(() => {})
  }
  const unsubscribe = new QueryObserver(queryClient, { ...TREE, staleTime: 30_000 }).subscribe(() => report(false))
  const onFocus = () => report(true)
  report(true)
  window.addEventListener('focus', onFocus)
  return () => {
    unsubscribe()
    window.removeEventListener('focus', onFocus)
  }
}

/** Starts a new session in a workspace picked from the shell's list. */
export async function openRecentWorkspace(router: AnyRouter, path: string): Promise<void> {
  // The menu can be older than the disk, or come from another window's
  // server. When the server cannot say, the new session reports the problem.
  const tree = await queryClient.fetchQuery({ ...TREE, staleTime: 0, retry: false }).catch(() => null)
  if (tree && !tree.repositories.some((repo) => repo.path === path && !repo.missing)) {
    useToastStore.getState().push({
      tone: 'error',
      title: `Couldn't open ${workspaceLabel(path)}`,
      description: 'The folder is missing, or it is no longer in your workspaces.',
    })
    return
  }
  startNewSession({ navigate: (args) => router.navigate(args), workspace: path })
}
