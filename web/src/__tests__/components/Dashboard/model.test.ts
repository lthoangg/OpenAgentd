import { describe, expect, it } from 'bun:test'
import { buildDashboard, checkoutsToRead, elapsed, locateCheckout } from '@/components/Dashboard/model'
import { layoutDiagram, CARD_H, PILL_H } from '@/components/Dashboard/layout'
import type { SessionResponse, WorkspaceStatusResponse } from '@/api/types'

const tree = {
  chat: { path: '/home/chat', name: 'Chat' },
  repositories: [
    { path: '/r/oad', name: 'openagentd', worktrees: [{ path: '/wt/lsp', name: 'lsp', managed: true, kind: 'worktree' as const }, { path: '/r/oad/web', name: 'web', managed: false, kind: 'folder' as const }] },
    { path: '/r/tf', name: 'TeachFlux', worktrees: [] },
  ],
}

const row = (id: string, workspace: string, activity: SessionResponse['activity'], extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id, title: `Session ${id}`, agent_name: null, created_at: '2026-12-14T10:00:00Z', updated_at: null, workspace, activity, ...extra,
})

const status = (branch: string | null, extra: Partial<WorkspaceStatusResponse> = {}): WorkspaceStatusResponse => ({ workspace: '', name: '', is_git_repo: true, branch, ...extra })
const statuses: Record<string, WorkspaceStatusResponse> = {
  '/r/oad': status('main', { dirty: { staged: 0, unstaged: 2, untracked: 0 }, commits_ahead: 2 }),
  '/r/oad/web': status('main'),
  '/wt/lsp': status('oad/lsp-switch'),
  '/r/tf': status(null),
}
const statusOf = (c: string) => statuses[c]

describe('Dashboard model', () => {
  it('files a worktree and a subfolder under their repository', () => {
    expect(locateCheckout('/wt/lsp', tree)).toEqual({ repository: '/r/oad', name: 'openagentd', worktree: true, chat: false })
    expect(locateCheckout('/r/oad/web', tree).worktree).toBe(false)
    expect(locateCheckout('/home/chat', tree).chat).toBe(true)
    expect(locateCheckout('/elsewhere/proj', tree)).toEqual({ repository: '/elsewhere/proj', name: 'proj', worktree: false, chat: false })
  })

  it('points sessions on the same repository and branch to one node, and a worktree to its own', () => {
    const model = buildDashboard([
      row('a', '/r/oad', 'working'),
      row('b', '/r/oad/web', 'working'),
      row('c', '/wt/lsp', 'waiting'),
      row('idle', '/r/oad', 'idle'),
    ], tree, statusOf)
    expect(model.repositories).toHaveLength(1)
    const [main, lsp] = model.repositories[0]!.nodes
    expect(main!.branch).toBe('main')
    expect(main!.sessions.map((s) => s.id)).toEqual(['a', 'b'])
    expect(main!.dirty).toBe(true)
    expect(main!.ahead).toBe(2)
    expect(lsp!.branch).toBe('oad/lsp-switch')
    expect(lsp!.worktree).toBe(true)
    expect(model.counts).toEqual({ working: 2, needs_input: 0, waiting: 1 })
  })

  it('keys a checkout with no branch by its path, gives Chat a node, and puts what needs you first', () => {
    const model = buildDashboard([row('t', '/r/tf', 'working'), row('q', '/home/chat', 'needs_input')], tree, statusOf)
    expect(model.repositories.map((r) => r.name)).toEqual(['Chat', 'TeachFlux'])
    expect(model.repositories[0]!.nodes[0]!.chat).toBe(true)
    expect(model.repositories[1]!.nodes[0]!.branch).toBeNull()
    expect(checkoutsToRead([row('t', '/r/tf', 'working'), row('q', '/home/chat', 'needs_input')], tree)).toEqual(['/r/tf'])
    // A Done session keeps its branch, so its checkout is still read.
    expect(checkoutsToRead([row('t', '/r/tf', 'working')], tree, [row('d', '/wt/lsp', 'idle')])).toEqual(['/r/tf', '/wt/lsp'])
  })

  it('hangs agents under the session that started them, with their handle and the task first', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'working'),
      row('ag', '/r/oad', 'needs_input', { parent_session_id: 'lead', agent_name: 'explorer#5', title: 'explorer#5: Map canvas tabs' }),
      row('sub', '/r/oad', 'working', { parent_session_id: 'ag', agent_name: 'agent#9' }),
    ], tree, statusOf)
    const sessions = model.repositories[0]!.nodes[0]!.sessions
    expect(sessions.map((s) => [s.id, s.depth, s.handle])).toEqual([['lead', 0, null], ['ag', 1, 'explorer#5'], ['sub', 2, 'agent#9']])
    expect(sessions[1]!.title).toBe('Map canvas tabs')
  })

  it('says two sessions edit one checkout, and shows a finished one as done', () => {
    const edits = { kind: 'tool' as const, label: 'patch · a.ts', edits: true }
    const model = buildDashboard([row('a', '/r/oad', 'working', { now: edits }), row('b', '/r/oad', 'working', { now: edits })], tree, statusOf, [row('gone', '/r/oad', 'working')])
    const node = model.repositories[0]!.nodes[0]!
    expect(node.editing).toBe(2)
    expect(node.sessions.find((s) => s.id === 'gone')!.state).toBe('done')
    expect(model.counts.working).toBe(2)
  })

  it('reads elapsed time in words', () => {
    const t0 = Date.parse('2026-12-14T10:00:00Z')
    expect(elapsed('2026-12-14T10:00:00Z', t0 + 42_000)).toBe('42s')
    expect(elapsed('2026-12-14T10:00:00Z', t0 + 4 * 60_000)).toBe('4m')
    expect(elapsed('2026-12-14T10:00:00Z', t0 + 72 * 60_000)).toBe('1h 12m')
  })
})

describe('Dashboard layout', () => {
  it('sets each branch pill level with its sessions, with one curve per session and a tree line per agent', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'working'),
      row('ag', '/r/oad', 'working', { parent_session_id: 'lead', agent_name: 'agent#1' }),
      row('wt', '/wt/lsp', 'working'),
    ], tree, statusOf)
    const layout = layoutDiagram(model.repositories, 800)
    expect(layout.edges).toHaveLength(3)
    expect(layout.tree).toHaveLength(1)
    const [lead, agent] = layout.sessions
    const mainPill = layout.pills[0]!
    expect(mainPill.y + PILL_H / 2).toBe((lead!.y + agent!.y + CARD_H) / 2)
    expect(agent!.x).toBeGreaterThan(lead!.x)
    expect(layout.clusters).toHaveLength(1)
    expect(layout.clusters[0]!.branches).toBe(2)
    // The second pill starts below the first.
    expect(layout.pills[1]!.y).toBeGreaterThan(mainPill.y + PILL_H)
  })
})
