import type { QueryClient } from '@tanstack/react-query'
import type { SessionResponse } from '@/api/types'
import { listSessions, setCodingWorkspaceVisibility } from '@/api/client'
import { queryKeys } from '@/queries'
import { removeWorkspace, sameWorkspacePath } from '@/utils/workspace'
import { startNewSession, type NewSessionNavigate } from '@/lib/new-session'

/**
 * Open a folder on a new-session draft. A folder the sidebar does not list
 * yet is registered first (un-hidden), so its row is there before the first
 * message creates a session in it. Resolves true when it added the folder.
 */
export async function openWorkspaceDraft(options: {
  path: string
  /** Already a row in the sidebar tree (or the Chat workspace). */
  listed: boolean
  currentSessionId?: string
  currentWorkspace?: string | null
  refreshWorkspaceTree: () => Promise<void>
  navigate: NewSessionNavigate
  setCodingWorkspaceVisibilityFn?: typeof setCodingWorkspaceVisibility
}): Promise<boolean> {
  if (!options.listed) {
    await (options.setCodingWorkspaceVisibilityFn ?? setCodingWorkspaceVisibility)(options.path, false)
    await options.refreshWorkspaceTree()
  }
  startNewSession({
    navigate: options.navigate,
    workspace: options.path,
    current: { sessionId: options.currentSessionId, workspace: options.currentWorkspace },
  })
  return !options.listed
}

/**
 * The session to resume out of ``rows`` (newest first): the newest one the
 * user started, not an agent's copy; the newest row when all are agents'.
 */
export function newestUserSession<T extends Pick<SessionResponse, 'parent_session_id'>>(rows: readonly T[]): T | undefined {
  return rows.find((session) => !session.parent_session_id) ?? rows[0]
}

/**
 * The newest session in ``workspace`` that the user started, or null
 * (created order). Delegated sessions are listed too, and a lead with many
 * agents has newer rows than its own, so a page is read, not one row.
 */
export async function latestTopLevelSession(
  workspace: string,
  listSessionsFn: typeof listSessions = listSessions,
): Promise<SessionResponse | null> {
  const page = await listSessionsFn(null, 20, { workspace })
  return newestUserSession(page.data.filter((session) => sameWorkspacePath(session.workspace, workspace))) ?? null
}

/**
 * Hide a repository from the sidebar. Its sessions stay in the backend, and
 * reopening the folder un-hides it.
 *
 * - Its worktrees are hidden with it: the workspace tree keeps listing a
 *   hidden repository while any worktree under it is still visible.
 * - Every hidden path leaves the saved workspace list before the view leaves
 *   it. The empty route reopens the last workspace, and resolving a session
 *   there would un-hide the workspace straight away.
 *
 * Everything up to the first request runs synchronously, so callers may
 * fire and forget. Returns ``expandedWorkspaces`` without the hidden paths.
 */
export async function confirmWorkspaceRemoval(options: {
  path: string
  /** Worktrees listed under the repository. */
  worktreePaths?: readonly string[]
  activeWorkspace: string | null
  expandedWorkspaces: Set<string>
  queryClient: QueryClient
  refreshWorkspaceTree: () => Promise<void>
  navigate: (args: { to: '/'; replace: true }) => void
  setCodingWorkspaceVisibilityFn?: typeof setCodingWorkspaceVisibility
}): Promise<Set<string>> {
  const paths = [options.path, ...(options.worktreePaths ?? [])]
  for (const path of paths) removeWorkspace(path)
  if (options.activeWorkspace && paths.includes(options.activeWorkspace)) {
    options.navigate({ to: '/', replace: true })
  }
  const setVisibility = options.setCodingWorkspaceVisibilityFn ?? setCodingWorkspaceVisibility
  await Promise.all(paths.map((path) => setVisibility(path, true)))
  await options.queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
  await options.refreshWorkspaceTree()
  const next = new Set(options.expandedWorkspaces)
  for (const path of paths) next.delete(path)
  return next
}

/**
 * Undo of ``confirmWorkspaceRemoval``: the repository and the worktrees
 * hidden with it are listed again. The view stays where it is.
 */
export async function restoreHiddenWorkspace(options: {
  paths: readonly string[]
  queryClient: QueryClient
  refreshWorkspaceTree: () => Promise<void>
  setCodingWorkspaceVisibilityFn?: typeof setCodingWorkspaceVisibility
}): Promise<void> {
  const setVisibility = options.setCodingWorkspaceVisibilityFn ?? setCodingWorkspaceVisibility
  await Promise.all(options.paths.map((path) => setVisibility(path, false)))
  await options.queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
  await options.refreshWorkspaceTree()
}
