import { describe, expect, it } from 'bun:test'
import { askOf, buildDashboard, checkoutsToRead, elapsed, familiesOf, filterLabel, indentWithin, locateCheckout, nodeLabel } from '@/components/Dashboard/model'
import { clusterHeightOf, layoutDiagram, CARD_H, CLUSTER_MAX_W, CLUSTER_MIN_W, PILL_GAP, PILL_H } from '@/components/Dashboard/layout'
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

  it('says a checkout has no branch only once its status is read', () => {
    const label = (status: null | undefined) => nodeLabel(buildDashboard([row('t', '/r/tf', 'working')], tree, () => status).repositories[0]!.nodes[0]!)
    expect(label(undefined)).toBe('')
    expect(label(null)).toBe('no branch')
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

  it('times a session from the message of yours it works on, not from its newest step', () => {
    const model = buildDashboard([
      row('a', '/r/oad', 'working', { prompted_at: '2026-12-14T10:05:00Z', last_message_at: '2026-12-14T10:09:00Z' }),
      row('old-server', '/r/oad', 'working', { last_message_at: '2026-12-14T10:09:00Z' }),
    ], tree, statusOf)
    expect(model.repositories[0]!.nodes[0]!.sessions.map((s) => s.since)).toEqual(['2026-12-14T10:05:00Z', '2026-12-14T10:09:00Z'])
  })

  it('shows every session that works, waits on you or waits on work, leads and agents alike', () => {
    const model = buildDashboard([
      row('plan', '/r/oad', 'needs_input', { now: { kind: 'question', label: 'Plan waits for your review' } }),
      row('ask', '/r/oad', 'needs_input', { now: { kind: 'question', label: 'Asks: Which?' } }),
      row('lead', '/r/oad', 'waiting', { now: { kind: 'waiting', label: 'Waiting for its agents' } }),
      row('ag', '/r/oad', 'waiting', { parent_session_id: 'lead', agent_name: 'agent#1', now: { kind: 'waiting', label: 'Waiting for bun test' } }),
      row('idle', '/r/oad', 'idle'),
    ], tree, statusOf)
    const sessions = model.repositories.flatMap((r) => r.nodes.flatMap((n) => n.sessions))
    expect(sessions.map((s) => [s.id, s.state]).sort((a, b) => a[0]!.localeCompare(b[0]!))).toEqual([['ag', 'waiting'], ['ask', 'needs_input'], ['lead', 'waiting'], ['plan', 'needs_input']])
    expect(model.counts).toEqual({ working: 0, needs_input: 2, waiting: 2 })
  })

  it('knows the lead of each agent whose lead is shown, wherever the lead works', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'waiting', { title: 'Ship the switch' }),
      row('ag', '/wt/lsp', 'working', { parent_session_id: 'lead', agent_name: 'agent#1' }),
      row('orphan', '/r/oad', 'working', { parent_session_id: 'gone', agent_name: 'agent#2' }),
    ], tree, statusOf)
    const all = model.repositories.flatMap((r) => r.nodes.flatMap((n) => n.sessions))
    const by = (id: string) => all.find((s) => s.id === id)!
    expect([by('lead').parent, by('ag').parent, by('orphan').parent]).toEqual([null, 'lead', null])
    // Its card stands under that lead, and its own branch has no family.
    expect([...familiesOf(model.repositories).values()].map((f) => f.map((s) => s.id))).toEqual([['lead', 'ag', 'orphan']])
    expect(filterLabel(model.repositories, { kind: 'node', key: by('ag').nodeKey })).toBe('openagentd, oad/lsp-switch')
  })

  it('indents an agent only under a lead that is in the same list, at most two levels', () => {
    const model = buildDashboard([
      row('a', '/r/oad', 'working'),
      row('b', '/r/oad', 'working', { parent_session_id: 'a' }),
      row('c', '/r/oad', 'working', { parent_session_id: 'b' }),
      row('d', '/r/oad', 'working', { parent_session_id: 'c' }),
      row('x', '/wt/lsp', 'working', { parent_session_id: 'a' }),
    ], tree, statusOf)
    const main = model.repositories[0]!.nodes.find((n) => !n.worktree)!.sessions
    expect([...indentWithin(main)]).toEqual([['a', 0], ['b', 1], ['c', 2], ['d', 2]])
    const other = model.repositories[0]!.nodes.find((n) => n.worktree)!.sessions
    // Its lead is on another branch.
    expect([...indentWithin(other)]).toEqual([['x', 0]])
  })

  it('says two sessions edit one checkout, and shows a finished one as done', () => {
    const edits = { kind: 'tool' as const, label: 'patch a.ts', edits: true }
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

  it('says what a session that needs you asks for: a question first, then a plan, else an approval', () => {
    expect(askOf({ now: { kind: 'question', label: 'Asks: Which?' }, plan_review: true })).toBe('answer')
    expect(askOf({ now: { kind: 'question', label: 'Plan waits for your review' } })).toBe('review')
    expect(askOf({ now: null, plan_review: true })).toBe('review')
    expect(askOf({ now: { kind: 'question', label: 'Waiting for your approval' } })).toBe('approve')
    const model = buildDashboard([row('q', '/r/oad', 'needs_input', { now: { kind: 'question', label: 'Asks: Why?' } }), row('w', '/r/oad', 'working')], tree, statusOf)
    expect(model.repositories[0]!.nodes[0]!.sessions.map((s) => [s.id, s.ask])).toEqual([['q', 'answer'], ['w', null]])
  })
})

describe('Dashboard layout', () => {
  it('stacks the branch pills in a box only as tall as them, with one curve per session and a tree line per agent', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'working'),
      row('ag', '/r/oad', 'working', { parent_session_id: 'lead', agent_name: 'agent#1' }),
      row('wt', '/wt/lsp', 'working'),
    ], tree, statusOf)
    const layout = layoutDiagram(model.repositories, 800)
    expect(layout.edges).toHaveLength(3)
    expect(layout.tree).toHaveLength(1)
    const [lead, agent] = layout.sessions
    expect(agent!.x).toBeGreaterThan(lead!.x)
    expect(layout.clusters).toHaveLength(1)
    const box = layout.clusters[0]!
    expect(box.branches).toBe(2)
    expect(box.height).toBe(clusterHeightOf(2))
    // The pills sit one under the other, inside the box.
    const [first, second] = layout.pills
    expect(second!.y).toBe(first!.y + PILL_H + PILL_GAP)
    expect(first!.y).toBeGreaterThan(box.y)
    expect(second!.y + PILL_H).toBeLessThan(box.y + box.height)
  })

  it('centres a repository box on its cards, never above them, and keeps repositories apart', () => {
    // Five cards beside a box of two pills: the box is centred on the cards.
    const many = buildDashboard([
      ...['a', 'b', 'c', 'd'].map((id) => row(id, '/r/oad', 'working')),
      row('wt', '/wt/lsp', 'working'),
      row('t', '/r/tf', 'working'),
    ], tree, statusOf)
    const layout = layoutDiagram(many.repositories, 800)
    const [oad, tf] = layout.clusters
    const cardsOf = (ids: string[]) => layout.sessions.filter((p) => ids.includes(p.session.id))
    const oadCards = cardsOf(['a', 'b', 'c', 'd', 'wt'])
    const top = Math.min(...oadCards.map((p) => p.y))
    const bottom = Math.max(...oadCards.map((p) => p.y + CARD_H))
    expect(oad!.height).toBe(clusterHeightOf(2))
    expect(oad!.y + oad!.height / 2).toBe((top + bottom) / 2)
    // The next repository starts below both this box and these cards.
    const tfCard = cardsOf(['t'])[0]!
    expect(tfCard.y).toBeGreaterThan(Math.max(bottom, oad!.y + oad!.height))
    expect(tf!.y).toBeGreaterThanOrEqual(tfCard.y)
    expect(tf!.y).toBeGreaterThan(oad!.y + oad!.height)
  })

  it('lets a box taller than its cards push the next repository down', () => {
    // One card beside a box with its title and one pill: the box is taller.
    const model = buildDashboard([row('a', '/r/oad', 'working'), row('t', '/r/tf', 'working')], tree, statusOf)
    const layout = layoutDiagram(model.repositories, 800)
    const oad = layout.clusters.find((c) => c.name === 'openagentd')!
    const a = layout.sessions.find((p) => p.session.id === 'a')!
    expect(oad.y + oad.height).toBeGreaterThan(a.y + CARD_H)
    // Never above the repository's card.
    expect(oad.y).toBe(a.y)
    const t = layout.sessions.find((p) => p.session.id === 't')!
    expect(t.y).toBeGreaterThan(oad.y + oad.height)
  })

  const sessionRows = (layout: ReturnType<typeof layoutDiagram>) => layout.sessions.map((p) => [p.session.id, p.x > 0 ? 'indented' : 'flush', p.y])

  it('draws an agent on another branch right under its lead, with a curve to its own branch', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'working'),
      row('other', '/r/oad', 'working'),
      row('ag', '/wt/lsp', 'working', { parent_session_id: 'lead', agent_name: 'agent#1' }),
    ], tree, statusOf)
    const layout = layoutDiagram(model.repositories, 800)
    const [lead, ag, other] = ['lead', 'ag', 'other'].map((id) => layout.sessions.find((p) => p.session.id === id)!)
    // Under its lead:
    expect(ag.y).toBe(lead.y + CARD_H + 8)
    // The next lead follows the family:
    expect(other.y).toBeGreaterThan(ag.y)
    expect(ag.x).toBeGreaterThan(lead.x)
    expect(layout.tree.map((t) => t.key)).toEqual(['ag'])
    // Its curve ends at the pill of its own branch, not its lead's.
    const pillOf = (key: string) => layout.pills.find((p) => p.key === key)!
    const edgeEnd = (id: string) => Number(layout.edges.find((e) => e.from === id)!.d.split(' ').pop())
    expect(edgeEnd('ag')).toBe(pillOf(ag.session.nodeKey).y + PILL_H / 2)
    expect(edgeEnd('lead')).toBe(pillOf(lead.session.nodeKey).y + PILL_H / 2)
    expect(ag.session.nodeKey).not.toBe(lead.session.nodeKey)
    expect(layout.edges).toHaveLength(3)
    expect(layout.pills).toHaveLength(2)
  })

  it('keeps a branch whose only sessions are agents of leads elsewhere, and an agent of an agent', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'working'),
      row('mid', '/wt/lsp', 'working', { parent_session_id: 'lead', agent_name: 'agent#1' }),
      row('leaf', '/r/tf', 'working', { parent_session_id: 'mid', agent_name: 'agent#2' }),
    ], tree, statusOf)
    const layout = layoutDiagram(model.repositories, 800)
    expect(sessionRows(layout).map(([id, indent]) => [id, indent])).toEqual([['lead', 'flush'], ['mid', 'indented'], ['leaf', 'indented']])
    const [lead, mid, leaf] = layout.sessions
    expect(leaf!.x).toBeGreaterThan(mid!.x)
    expect(layout.pills).toHaveLength(3)
    const ys = layout.pills.map((p) => p.y).sort((a, b) => a - b)
    // The pills do not overlap.
    expect(ys.every((y, i) => i === 0 || y >= ys[i - 1]! + PILL_H)).toBe(true)
    // The tree line of each agent starts at its own lead's row.
    expect(layout.tree.map((t) => t.key)).toEqual(['mid', 'leaf'])
    expect(lead!.y).toBeLessThan(mid!.y)
  })

  it('ties an agent to its lead with a tree line from the lead\'s card to its own, on another branch and in another repository', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'working'),
      row('branch', '/wt/lsp', 'working', { parent_session_id: 'lead', agent_name: 'agent#1' }),
      row('repo', '/r/tf', 'working', { parent_session_id: 'lead', agent_name: 'agent#2' }),
    ], tree, statusOf)
    const layout = layoutDiagram(model.repositories, 800)
    const rowOf = (id: string) => layout.sessions.find((p) => p.session.id === id)!
    const lead = rowOf('lead')
    expect(layout.tree.map((t) => t.key)).toEqual(['branch', 'repo'])
    for (const t of layout.tree) {
      const agent = rowOf(t.key)
      const [from, to] = [/^M(\S+) (\S+) V/.exec(t.d)!, /H(\S+)$/.exec(t.d)!]
      // From under the lead's card, in the gutter left of the agent's, so no card hides it.
      expect(Number(from[2])).toBe(lead.y + CARD_H)
      expect(Number(from[1])).toBe(agent.x / 2)
      expect(t.d).toContain(` ${agent.y + CARD_H / 2} `)
      expect(Number(to[1])).toBe(agent.x)
    }
    expect(rowOf('repo').y).toBe(rowOf('branch').y + CARD_H + 8)
  })

  it('stands an agent on its own when its lead is not shown, and under a filter', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'working'),
      row('ag', '/wt/lsp', 'working', { parent_session_id: 'lead', agent_name: 'agent#1' }),
    ], tree, statusOf)
    const onlyAgent = layoutDiagram(model.repositories.map((r) => ({ ...r, nodes: r.nodes.filter((n) => n.worktree) })), 800)
    expect(sessionRows(onlyAgent).map(([id, indent]) => [id, indent])).toEqual([['ag', 'flush']])
    expect(onlyAgent.tree).toHaveLength(0)
  })

  it('sizes a repository box to its longest branch row, from 240 to 560px, whatever the window', () => {
    const short = buildDashboard([row('a', '/r/tf', 'working')], tree, (c) => (c === '/r/tf' ? status('main') : undefined))
    const wide = layoutDiagram(short.repositories, 1600)
    expect(wide.clusters[0]!.width).toBe(CLUSTER_MIN_W)
    expect(wide.width).toBe(wide.clusters[0]!.x + CLUSTER_MIN_W)
    // A long branch with tags widens its box, up to the cap.
    const long = buildDashboard([row('a', '/r/oad', 'working'), row('b', '/wt/lsp', 'working')], tree, (c) => (c === '/wt/lsp' ? status('oad/a-branch-name-that-goes-on-and-on-and-on-and-on-forever', { commits_ahead: 3 }) : statuses[c]))
    expect(layoutDiagram(long.repositories, 1600).clusters[0]!.width).toBe(CLUSTER_MAX_W)
    const mid = buildDashboard([row('a', '/r/oad', 'working'), row('b', '/wt/lsp', 'working')], tree, statusOf)
    const midWidth = layoutDiagram(mid.repositories, 1600).clusters[0]!.width
    expect(midWidth).toBeGreaterThan(CLUSTER_MIN_W)
    expect(midWidth).toBeLessThan(CLUSTER_MAX_W)
    // Session cards keep their width; the box no longer follows the window.
    expect(layoutDiagram(mid.repositories, 1200).clusters[0]!.width).toBe(midWidth)
    for (const pill of layoutDiagram(mid.repositories, 1600).pills) expect(pill.width).toBe(midWidth - 24)
  })

  /** How often two curves cross, read off the drawing. */
  const crossed = (ends: Array<[number, number]>) => ends.reduce((sum, [a, b], i) => sum + ends.slice(i + 1).filter(([c, d]) => (a - c) * (b - d) < 0).length, 0)
  const endsOf = (layout: ReturnType<typeof layoutDiagram>) => layout.edges.map((e): [number, number] => [Number(/^M\S+ (\S+)/.exec(e.d)![1]), Number(e.d.split(' ').pop())])

  it('stacks the branches in the order of their cards, so an agent elsewhere does not cross the rest', () => {
    const model = buildDashboard([
      row('lead', '/r/oad', 'working'),
      row('ag', '/wt/c', 'needs_input', { parent_session_id: 'lead', agent_name: 'agent#1' }),
      row('b', '/wt/lsp', 'working'),
    ], tree, (c) => (c === '/wt/c' ? status('zz') : statuses[c]))
    // All three in one repository: the agent's branch needs you, so the model lists it first.
    const repo = { ...model.repositories.find((r) => r.name === 'openagentd')!, nodes: model.repositories.flatMap((r) => r.nodes) }
    const layout = layoutDiagram([repo], 1200)
    expect(crossed(endsOf(layout))).toBe(0)
    expect(layout.pills.map((p) => p.key.split('\u0000')[1])).toEqual(['main', 'zz', 'oad/lsp-switch'])
  })

  it('never crosses more curves than the model\'s own order, with 30 sessions on seven branches', () => {
    let seed = 7
    const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n }
    let fewer = 0
    for (let round = 0; round < 60; round += 1) {
      const places = Array.from({ length: 7 }, (_, i) => `/b/${i}`)
      const big = { chat: null, repositories: [{ path: '/b/0', name: 'big', worktrees: places.slice(1).map((path) => ({ path, name: path, managed: true, kind: 'worktree' as const })) }] }
      const states = ['working', 'waiting', 'needs_input'] as const
      const rows = Array.from({ length: 30 }, (_, i) => row(`s${i}`, places[random(7)]!, states[random(3)]!, i > 5 && random(2) ? { parent_session_id: `s${random(6)}`, agent_name: `agent#${i}` } : {}))
      const model = buildDashboard(rows, big, (c) => status(c))
      const layout = layoutDiagram(model.repositories, 1200)
      const slots = layout.pills.map((p) => p.y + PILL_H / 2).sort((a, b) => a - b)
      const slotOf = new Map(model.repositories[0]!.nodes.map((n, i) => [n.key, slots[i]!]))
      const now = crossed(endsOf(layout))
      const before = crossed(layout.sessions.map((p): [number, number] => [p.y, slotOf.get(p.session.nodeKey)!]))
      expect(layout.sessions).toHaveLength(30)
      expect(now).toBeLessThanOrEqual(before)
      if (now < before) fewer += 1
    }
    // Usually fewer, not only never more.
    expect(fewer).toBeGreaterThan(30)
  })
})
