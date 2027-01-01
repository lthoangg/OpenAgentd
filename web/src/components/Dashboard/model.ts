/**
 * The Dashboard's picture of what runs (pure, so it is tested without
 * rendering): every active session, the checkout it works in resolved to a
 * repository and a branch, and one node per repository + branch that the
 * sessions on it point to. Git lets a branch be checked out in one place
 * only, so repository + branch is one checkout, except a detached HEAD,
 * which keys by its checkout path.
 */
import { sessionActivity } from '@/lib/active-sessions'
import type { CodingWorkspaceTreeChat, CodingWorkspaceTreeRepository, SessionNow, SessionResponse, WorkspaceStatusResponse } from '@/api/types'

/** `done`: its work ended; it stays a minute, or while it is unread. */
export type DashboardState = 'working' | 'needs_input' | 'waiting' | 'done'

/** What a session that needs you waits for: a plan to review, a question, an approval. */
export type DashboardAsk = 'review' | 'answer' | 'approve'

export interface DashboardSession {
  id: string
  title: string
  /** An agent's handle (`agent#2`); null for a session the user started. */
  handle: string | null
  state: DashboardState
  /** What it needs from you; null unless it needs you. */
  ask: DashboardAsk | null
  /** What it does now (the server's `now`), when it says. */
  now: SessionNow | null
  /** When the message it works on was sent, for the elapsed time. */
  since: string | null
  workspace: string
  /** 0 for a session the user started, 1 for its agent, 2 for an agent's agent. */
  depth: number
  /** The session that started it, when that one is listed too (on any branch). */
  parent: string | null
  /** Its place in the order of the listed sessions, each under its lead. */
  order: number
  nodeKey: string
}

export interface DashboardNode {
  key: string
  /** The repository's path (Chat's, or the folder's when it is not in one). */
  repository: string
  repositoryName: string
  /** null: Chat, a plain folder, or a detached HEAD. */
  branch: string | null
  /** The checkout's git status has been read, so a missing branch is a fact. */
  statusKnown: boolean
  checkout: string
  worktree: boolean
  chat: boolean
  dirty: boolean
  ahead: number
  behind: number
  sessions: DashboardSession[]
  /** Two or more of its sessions edited files in their current turn. */
  editing: number
}

export interface DashboardRepository {
  path: string
  name: string
  nodes: DashboardNode[]
}

export interface DashboardModel {
  repositories: DashboardRepository[]
  counts: Record<Exclude<DashboardState, 'done'>, number>
}

/** What the Dashboard is narrowed to: one repository + branch, or one repository. */
export type DashboardFilter = { kind: 'node'; key: string } | { kind: 'repository'; path: string } | null

export function applyFilter(repositories: DashboardRepository[], filter: DashboardFilter): DashboardRepository[] {
  if (!filter) return repositories
  if (filter.kind === 'repository') return repositories.filter((r) => r.path === filter.path)
  return repositories.map((r) => ({ ...r, nodes: r.nodes.filter((n) => n.key === filter.key) })).filter((r) => r.nodes.length > 0)
}

/** The filter's name, for "Only <name>". */
export function filterLabel(repositories: DashboardRepository[], filter: DashboardFilter): string | undefined {
  if (filter?.kind === 'repository') return repositories.find((r) => r.path === filter.path)?.name
  if (filter?.kind !== 'node') return undefined
  const node = repositories.flatMap((r) => r.nodes).find((n) => n.key === filter.key)
  return node ? [node.repositoryName, nodeLabel(node)].filter(Boolean).join(', ') : undefined
}

interface Tree {
  repositories?: CodingWorkspaceTreeRepository[]
  chat?: CodingWorkspaceTreeChat | null
}

function baseName(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path
}

/** The repository `workspace` belongs to, and whether it is a worktree of it. */
export function locateCheckout(workspace: string, tree: Tree | undefined): { repository: string; name: string; worktree: boolean; chat: boolean } {
  if (tree?.chat?.path === workspace) return { repository: workspace, name: 'Chat', worktree: false, chat: true }
  for (const repo of tree?.repositories ?? []) {
    if (repo.path === workspace) return { repository: repo.path, name: repo.name, worktree: false, chat: false }
    const checkout = repo.worktrees.find((w) => w.path === workspace)
    if (checkout) return { repository: repo.path, name: repo.name, worktree: checkout.kind !== 'folder', chat: false }
  }
  return { repository: workspace, name: baseName(workspace), worktree: false, chat: false }
}

function stateOf(session: SessionResponse): Exclude<DashboardState, 'done'> | null {
  const activity = sessionActivity(session)
  return activity === 'idle' ? null : activity
}

/**
 * What a session that needs you asks for, in the server's order
 * (`session_now.rs`): a pending question first, then a plan in review, else
 * a tool call to approve.
 */
export function askOf(session: Pick<SessionResponse, 'now' | 'plan_review'>): DashboardAsk {
  const label = session.now?.label ?? ''
  if (label.startsWith('Asks:')) return 'answer'
  if (session.plan_review || label === 'Plan waits for your review') return 'review'
  return 'approve'
}

/** Its second line is a tool call, so it reads as code; a question, a wait and Thinking are words. */
export function isCommand(now: SessionNow | null): boolean {
  return now?.kind === 'tool' && now.label !== 'Thinking'
}

/** An agent's title starts with its handle (`agent#2: Map the flow`): the task leads instead. */
function titleOf(session: SessionResponse): string {
  const title = session.title?.trim() || 'New session'
  const prefix = session.agent_name ? `${session.agent_name}: ` : null
  return prefix && title.startsWith(prefix) ? title.slice(prefix.length) : title
}

function nodeKey(repository: string, branch: string | null, checkout: string): string {
  return branch ? `${repository}\u0000${branch}` : `${repository}\u0000@${checkout}`
}

/** What a branch pill says: the branch, Chat, why there is none, or nothing while that is being read. */
export function nodeLabel(node: DashboardNode): string {
  if (node.chat) return 'Chat'
  if (!node.statusKnown) return ''
  return node.branch ?? (node.worktree ? 'detached' : 'no branch')
}

/**
 * Sessions under the ones that started them, at every depth, in the order
 * the server listed the leads; an agent whose lead is not active stands
 * on its own.
 */
function ordered(sessions: SessionResponse[]): Array<{ session: SessionResponse; depth: number; parent: SessionResponse | null }> {
  const ids = new Set(sessions.map((s) => s.id))
  const children = new Map<string, SessionResponse[]>()
  for (const s of sessions) {
    const parent = s.parent_session_id
    if (parent && ids.has(parent)) children.set(parent, [...(children.get(parent) ?? []), s])
  }
  const out: Array<{ session: SessionResponse; depth: number; parent: SessionResponse | null }> = []
  const walk = (s: SessionResponse, depth: number, parent: SessionResponse | null) => {
    out.push({ session: s, depth, parent })
    for (const child of children.get(s.id) ?? []) walk(child, Math.min(depth + 1, 2), s)
  }
  for (const s of sessions) if (!s.parent_session_id || !ids.has(s.parent_session_id)) walk(s, 0, null)
  return out
}

/**
 * How far each of `sessions` (agents after the session that started them)
 * is indented: under a lead in the same list, one level further, two at
 * most; an agent whose lead is not in it (another branch, filtered out)
 * stands flush.
 */
export function indentWithin(sessions: Array<Pick<DashboardSession, 'id' | 'parent'>>): Map<string, number> {
  const depth = new Map<string, number>()
  for (const s of sessions) {
    const above = s.parent === null ? undefined : depth.get(s.parent)
    depth.set(s.id, above === undefined ? 0 : Math.min(above + 1, 2))
  }
  return depth
}

/**
 * The cards under each branch, by node key: the sessions on it that nobody
 * listed started, each followed by its agents (and theirs), whichever branch
 * those work on. A branch with only agents of leads elsewhere has no entry.
 */
export function familiesOf(repositories: DashboardRepository[]): Map<string, DashboardSession[]> {
  const shown = new Map(repositories.flatMap((r) => r.nodes.flatMap((n) => n.sessions)).map((s) => [s.id, s]))
  const sorted = [...shown.values()].sort((a, b) => a.order - b.order)
  const childrenOf = new Map<string, DashboardSession[]>()
  for (const s of sorted) if (s.parent !== null && shown.has(s.parent)) childrenOf.set(s.parent, [...(childrenOf.get(s.parent) ?? []), s])
  const families = new Map<string, DashboardSession[]>()
  const walk = (s: DashboardSession, into: DashboardSession[]) => {
    into.push(s)
    for (const child of childrenOf.get(s.id) ?? []) walk(child, into)
  }
  for (const s of sorted) {
    if (s.parent !== null && shown.has(s.parent)) continue
    const family = families.get(s.nodeKey) ?? []
    families.set(s.nodeKey, family)
    walk(s, family)
  }
  return families
}

const RANK: Record<DashboardState, number> = { needs_input: 0, working: 1, waiting: 2, done: 3 }

/**
 * The Dashboard's model from the active sessions, the workspace tree and
 * each checkout's git status. `done`: sessions whose work ended (just now,
 * or still unread), shown as Done where they were.
 */
export function buildDashboard(
  active: SessionResponse[],
  tree: Tree | undefined,
  statusOf: (checkout: string) => WorkspaceStatusResponse | null | undefined,
  done: SessionResponse[] = [],
): DashboardModel {
  const counts: Record<Exclude<DashboardState, 'done'>, number> = { working: 0, needs_input: 0, waiting: 0 }
  const doneIds = new Set(done.map((s) => s.id))
  const live = [...active.filter((s) => s.workspace && stateOf(s) && !doneIds.has(s.id)), ...done.filter((s) => s.workspace)]
  const nodes = new Map<string, DashboardNode>()
  const repos = new Map<string, DashboardRepository>()
  for (const [order, { session, depth, parent }] of ordered(live).entries()) {
    const state: DashboardState = doneIds.has(session.id) ? 'done' : stateOf(session)!
    if (state !== 'done') counts[state] += 1
    const workspace = session.workspace!
    const where = locateCheckout(workspace, tree)
    const status = where.chat ? undefined : statusOf(workspace)
    const branch = status?.is_git_repo ? (status.branch ?? null) : null
    const key = nodeKey(where.repository, branch, workspace)
    let node = nodes.get(key)
    if (!node) {
      const dirty = status?.dirty
      node = {
        key,
        repository: where.repository,
        repositoryName: where.name,
        branch,
        checkout: workspace,
        worktree: where.worktree,
        chat: where.chat,
        statusKnown: status !== undefined,
        dirty: Boolean(dirty && dirty.staged + dirty.unstaged + dirty.untracked > 0),
        ahead: status?.commits_ahead ?? 0,
        behind: status?.commits_behind ?? 0,
        sessions: [],
        editing: 0,
      }
      nodes.set(key, node)
      let repo = repos.get(where.repository)
      if (!repo) {
        repo = { path: where.repository, name: where.name, nodes: [] }
        repos.set(where.repository, repo)
      }
      repo.nodes.push(node)
    }
    node.sessions.push({
      id: session.id,
      title: titleOf(session),
      handle: depth > 0 || session.parent_session_id ? (session.agent_name ?? null) : null,
      state,
      ask: state === 'needs_input' ? askOf(session) : null,
      now: state === 'done' ? null : (session.now ?? null),
      since: session.prompted_at ?? session.last_message_at ?? session.updated_at ?? session.created_at,
      workspace,
      depth,
      parent: parent?.id ?? null,
      order,
      nodeKey: key,
    })
  }
  for (const node of nodes.values()) {
    const edited = node.sessions.filter((s) => s.now?.edits).length
    node.editing = edited >= 2 ? edited : 0
  }
  // What needs you first, then what works, then what waits; the main
  // checkout of a repository before its worktrees.
  const nodeRank = (n: DashboardNode) => Math.min(...n.sessions.map((s) => RANK[s.state]))
  const repositories = [...repos.values()]
  for (const repo of repositories) repo.nodes.sort((a, b) => nodeRank(a) - nodeRank(b) || Number(a.worktree) - Number(b.worktree))
  repositories.sort((a, b) => Math.min(...a.nodes.map(nodeRank)) - Math.min(...b.nodes.map(nodeRank)) || Number(a.nodes[0]!.chat) - Number(b.nodes[0]!.chat))
  return { repositories, counts }
}

/**
 * The checkouts to read git status for: every one with an active session or
 * one shown as Done (so it stays under its branch), except Chat.
 */
export function checkoutsToRead(active: SessionResponse[], tree: Tree | undefined, done: SessionResponse[] = []): string[] {
  const out = new Set<string>()
  for (const s of [...active.filter(stateOf), ...done]) if (s.workspace && !locateCheckout(s.workspace, tree).chat) out.add(s.workspace)
  return [...out]
}

/** `4m`, `1h 12m`: how long since `since`. */
export function elapsed(since: string | null, now: number): string {
  if (!since) return ''
  const secs = Math.max(0, Math.floor((now - Date.parse(since)) / 1000))
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}
