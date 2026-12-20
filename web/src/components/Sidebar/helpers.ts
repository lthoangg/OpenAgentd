import type {
  CodingWorkspaceTreeRepository,
  CodingWorkspaceTreeWorktree,
  SessionResponse,
} from '@/api/types'
import { activeRows } from '@/lib/active-sessions'

export function toggleExpandedPath(current: Set<string>, path: string): Set<string> {
  const next = new Set(current)
  if (next.has(path)) next.delete(path)
  else next.add(path)
  return next
}

export function addExpandedPaths(
  current: Set<string>,
  paths: Array<string | null | undefined>,
): Set<string> {
  const next = new Set(current)
  for (const path of paths) {
    if (path) next.add(path)
  }
  return next
}

export function buildWorktreeSourceByDirectory(
  workspaceTree: CodingWorkspaceTreeRepository[],
): Map<string, string> {
  const worktreeSourceByDirectory = new Map<string, string>()
  for (const repo of workspaceTree) {
    for (const item of repo.worktrees) {
      worktreeSourceByDirectory.set(item.path, repo.path)
    }
  }
  return worktreeSourceByDirectory
}

export function sourceWorkspacePaths(
  workspaceTree: CodingWorkspaceTreeRepository[],
  removedWorktreePaths: Set<string>,
): string[] {
  return workspaceTree
    .map((repo) => repo.path)
    .filter((path) => !removedWorktreePaths.has(path))
}

/**
 * The Workspace view's repository order: those in a workspace group first,
 * clustered by group (in ``groupIds`` order; a repository in several groups
 * sits under its first), then the rest. Within each part the most recently
 * active repository leads — its newest loaded session across its own path
 * and its worktrees. Repositories with no loaded session keep tree order
 * after the active ones.
 */
export function orderWorkspacePaths(
  paths: readonly string[],
  repositoryByPath: ReadonlyMap<string, CodingWorkspaceTreeRepository>,
  groupIds: readonly string[],
  sessionsByWorkspace: ReadonlyMap<string, readonly SessionResponse[]>,
): string[] {
  const groupRank = (path: string) => {
    const ids = repositoryByPath.get(path)?.group_ids ?? []
    const rank = groupIds.findIndex((id) => ids.includes(id))
    return rank === -1 ? groupIds.length : rank
  }
  const activity = (path: string) => {
    const repository = repositoryByPath.get(path)
    const checkouts = [path, ...(repository?.worktrees ?? []).map((item) => item.path)]
    let newest = ''
    for (const checkout of checkouts) {
      for (const session of sessionsByWorkspace.get(checkout) ?? []) {
        const time = sessionActivityTime(session) ?? ''
        if (time > newest) newest = time
      }
    }
    return newest
  }
  const keyed = paths.map((path, index) => ({ path, index, rank: groupRank(path), time: activity(path) }))
  keyed.sort((a, b) => a.rank - b.rank || b.time.localeCompare(a.time) || a.index - b.index)
  return keyed.map((item) => item.path)
}

/**
 * The workspaces ✎'s hold menu offers on the phone, top to bottom: Chat,
 * then the others most recently active last (nearest the thumb), then the
 * current one at the bottom, right above ✎. ``recent`` is newest first; at
 * most ``limit`` rows in all.
 */
export function newSessionChoicePaths(
  current: string | null,
  chatPath: string | null,
  recent: readonly string[],
  limit = 6,
): string[] {
  const chat = chatPath && chatPath !== current ? [chatPath] : []
  const room = Math.max(0, limit - chat.length - (current ? 1 : 0))
  const others = recent.filter((path) => path !== current && path !== chatPath).slice(0, room).reverse()
  return [...chat, ...others, ...(current ? [current] : [])]
}

export function groupSessionsByWorkspace(
  sessions: SessionResponse[],
): Map<string, SessionResponse[]> {
  const byWorkspace = new Map<string, SessionResponse[]>()
  for (const session of sessions) {
    if (!session.workspace) continue
    const existing = byWorkspace.get(session.workspace)
    if (existing) existing.push(session)
    else byWorkspace.set(session.workspace, [session])
  }
  return byWorkspace
}

export function visibleNestedWorktrees(
  repository: CodingWorkspaceTreeRepository | undefined,
  removedWorktreePaths: Set<string>,
): CodingWorkspaceTreeWorktree[] {
  const items = (repository?.worktrees ?? []).filter(
    (item) => !removedWorktreePaths.has(item.path),
  )
  // Worktrees first, then subfolders: two kinds, never interleaved.
  return [...items.filter((item) => item.kind !== 'folder'), ...items.filter((item) => item.kind === 'folder')]
}

/** How a repository's checkouts read: ``2 worktrees · 1 folder``. */
export function checkoutCountLabel(items: readonly CodingWorkspaceTreeWorktree[]): string {
  const folders = items.filter((item) => item.kind === 'folder').length
  const worktrees = items.length - folders
  const parts = []
  if (worktrees > 0 || folders === 0) parts.push(`${worktrees} ${worktrees === 1 ? 'worktree' : 'worktrees'}`)
  if (folders > 0) parts.push(`${folders} ${folders === 1 ? 'folder' : 'folders'}`)
  return parts.join(' · ')
}

/**
 * The checkouts a repository row lists: all of them (its own path, each
 * visible worktree, and checkouts gone from the list whose sessions it
 * keeps), or the one ``selectedPath`` names. A selection that no longer
 * exists falls back to all.
 */
export function repositoryCheckouts(
  path: string,
  repository: CodingWorkspaceTreeRepository | undefined,
  removedWorktreePaths: Set<string>,
  selectedPath: string | undefined,
): {
  worktrees: CodingWorkspaceTreeWorktree[]
  /** The one checkout shown, or ``null`` for all of them. */
  selected: string | null
  selectedWorktree: CodingWorkspaceTreeWorktree | null
  listPaths: string[]
  /** Every checkout whose sessions the row can list, whatever is selected. */
  allPaths: string[]
  worktreeNames: Map<string, string>
} {
  const worktrees = visibleNestedWorktrees(repository, removedWorktreePaths)
  const selectedWorktree = worktrees.find((item) => item.path === selectedPath) ?? null
  const selected = selectedPath === path || selectedWorktree ? (selectedPath ?? null) : null
  const listed = new Set([path, ...worktrees.map((item) => item.path)])
  const former = (repository?.former_checkouts ?? []).filter((item) => !listed.has(item.path))
  const allPaths = [path, ...worktrees.map((item) => item.path), ...former.map((item) => item.path)]
  return {
    worktrees,
    selected,
    selectedWorktree,
    listPaths: selected ? [selected] : allPaths,
    allPaths,
    worktreeNames: new Map([...worktrees, ...former].map((item) => [item.path, item.name])),
  }
}

/** One headed group of the sidebar's flat session views. */
export interface SessionGroup {
  id: string
  label: string
  sessions: SessionResponse[]
}

/**
 * When a session was last used: its newest message. ``updated_at`` stands in
 * for a server that predates ``last_message_at``.
 */
export function sessionActivityTime(session: SessionResponse): string | null {
  return session.last_message_at ?? session.updated_at ?? session.created_at
}

/** Days without activity after which a workspace folds under "N older workspaces". */
export const OLDER_WORKSPACE_DAYS = 14

/** Whether a workspace last active at ``at`` has been idle long enough to fold; no date reads as recent. */
export function isOlderWorkspace(at: string | null | undefined, now: number): boolean {
  const time = at ? Date.parse(at) : Number.NaN
  return !Number.isNaN(time) && now - time >= OLDER_WORKSPACE_DAYS * 86_400_000
}

/**
 * Needs you · Running · Recent. ``active`` is every session running or
 * waiting (one page, any age); ``recent`` the paged list, which may repeat
 * them. Keeps each input's order and drops empty groups. A session shows in
 * one place only: pinned ones live in Pinned (which carries their status),
 * never again under Needs you, Running or Recent.
 */
export function groupSessionsByStatus(
  recentRows: readonly SessionResponse[],
  activeSessions: readonly SessionResponse[],
): SessionGroup[] {
  // Agents show under their lead; an older server ignores `top_level` and lists them.
  const recent = recentRows.filter((session) => !session.pinned_at && !session.parent_session_id)
  const { needsYou, running: working } = activeRows(activeSessions.filter((session) => !session.pinned_at))
  const activeIds = new Set([...needsYou, ...working].map((session) => session.id))
  const groups: SessionGroup[] = [
    { id: 'needs_input', label: 'Needs you', sessions: needsYou },
    { id: 'running', label: 'Running', sessions: working },
    { id: 'recent', label: 'Recent', sessions: recent.filter((session) => !activeIds.has(session.id)) },
  ]
  return groups.filter((group) => group.sessions.length > 0)
}

/**
 * A session's title where the row does not say what it belongs to: an
 * automation's run is titled "Run 6", so outside its automation's fold it
 * reads "PR triage · Run 6".
 */
export function sessionListTitle(session: Pick<SessionResponse, 'title' | 'scheduled_task_name'>): string {
  const title = session.title || 'Untitled'
  const task = session.scheduled_task_name
  return task && /^Run( \d+)?$/.test(title) ? `${task} · ${title}` : title
}

/** The sidebar's fold key of an automation's runs, beside lead session ids in ``unfoldedLeads``. */
export function automationFoldKey(workspace: string, name: string): string {
  return `automation:${workspace}:${name}`
}
