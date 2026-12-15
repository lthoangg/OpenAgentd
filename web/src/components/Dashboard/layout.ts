/**
 * Where each piece of the Dashboard's diagram sits (pure, so it is tested
 * without a browser): sessions in a column on the left, agents indented
 * under the session that started them; one cluster per repository on the
 * right, as wide as its longest branch row (240–420px) and only as tall as
 * its branch pills, stacked and centred on the repository's cards; and the
 * curves from each card to its own branch's pill. Row widths are estimated
 * from the text (the pill's monospace label, its tags), so the layout needs
 * no measuring pass.
 */
import { indentWithin, nodeLabel, type DashboardNode, type DashboardRepository, type DashboardSession } from './model'

export const CARD_H = 48
const CARD_GAP = 8
const NODE_GAP = 18
const REPO_GAP = 20
const LABEL_H = 30
const CLUSTER_PAD = 10
export const PILL_H = 36
/** Between stacked branch pills in a repository box. */
export const PILL_GAP = 6
const INDENT = 22
const CURVE_GAP = 72
const PILL_INSET = 12
export const CLUSTER_MIN_W = 240
export const CLUSTER_MAX_W = 420
/** JetBrains Mono at 12px (the pill's label) and the UI font at 11px (its tags), per character. */
const MONO_CHAR = 7.2
const META_CHAR = 6.6
const ROW_GAP = 6

export interface PlacedSession { session: DashboardSession; x: number; y: number; width: number }
export interface PlacedPill { key: string; x: number; y: number; width: number }
export interface PlacedCluster { path: string; name: string; branches: number; x: number; y: number; width: number; height: number }
export interface Edge { from: string; to: string; state: DashboardSession['state']; d: string }
export interface TreeLine { key: string; d: string }

export interface DiagramLayout {
  width: number
  height: number
  sessions: PlacedSession[]
  pills: PlacedPill[]
  clusters: PlacedCluster[]
  edges: Edge[]
  tree: TreeLine[]
}

/**
 * The rows of one branch's group, top to bottom: the sessions on it that
 * nobody listed started, each followed by its agents (and theirs), whichever
 * branch those work on. The pill a row's curve ends at is its own branch's.
 */
function groupRows(roots: DashboardSession[], childrenOf: Map<string, DashboardSession[]>): DashboardSession[] {
  const rows: DashboardSession[] = []
  const walk = (s: DashboardSession) => {
    rows.push(s)
    for (const child of childrenOf.get(s.id) ?? []) walk(child)
  }
  for (const root of roots) walk(root)
  return rows
}

/** The words a branch pill shows after its label, as BranchPill draws them. */
export function pillTags(node: DashboardNode): Array<{ text: string; warn: boolean }> {
  const tags: Array<{ text: string; warn: boolean }> = []
  if (node.editing >= 2) tags.push({ text: `${node.editing} editing`, warn: true })
  if (node.worktree) tags.push({ text: 'worktree', warn: false })
  if (node.dirty) tags.push({ text: 'uncommitted', warn: true })
  if (node.ahead > 0) tags.push({ text: `↑${node.ahead}`, warn: false })
  if (node.behind > 0) tags.push({ text: `↓${node.behind}`, warn: false })
  return tags
}

/** About how wide a branch pill's content is: borders, padding and its ⋯ (with its gap) included. */
export function pillContentWidth(node: DashboardNode): number {
  const icon = !node.chat && node.branch ? 12 + ROW_GAP : 0
  const label = Math.max(54, nodeLabel(node).length * MONO_CHAR)
  const tags = pillTags(node).reduce((sum, tag) => sum + tag.text.length * META_CHAR + 12 + ROW_GAP, 0)
  const count = 18 + ROW_GAP
  return Math.ceil(16 + icon + label + tags + count + 32)
}

/** A repository box's height: its title and its branch pills, stacked. */
export function clusterHeightOf(branches: number): number {
  return LABEL_H + branches * PILL_H + Math.max(0, branches - 1) * PILL_GAP + CLUSTER_PAD
}

/** A repository cluster's width: its longest branch row (or its title), within 240–420px. */
export function clusterWidthOf(repo: DashboardRepository): number {
  const title = repo.name.length * 7 + 16 + (repo.nodes.length > 1 ? 80 : 0)
  const rows = Math.max(0, ...repo.nodes.map((n) => pillContentWidth(n) + PILL_INSET * 2))
  return Math.round(Math.min(CLUSTER_MAX_W, Math.max(CLUSTER_MIN_W, title, rows)))
}

export function layoutDiagram(repositories: DashboardRepository[], width: number): DiagramLayout {
  const sessionWidth = Math.round(Math.min(400, Math.max(240, width * 0.44)))
  const clusterX = sessionWidth + CURVE_GAP
  const sessions: PlacedSession[] = []
  const pills: PlacedPill[] = []
  const clusters: PlacedCluster[] = []
  const edges: Edge[] = []
  const tree: TreeLine[] = []
  // A session whose lead is shown stands under it, even when it works on
  // another branch: its row goes with the lead's, and only its curve goes
  // to its own branch. Without a lead in view (filtered out, not active) it
  // heads its own group.
  const shown = new Map(repositories.flatMap((r) => r.nodes.flatMap((n) => n.sessions)).map((s) => [s.id, s]))
  const childrenOf = new Map<string, DashboardSession[]>()
  const rootsOf = new Map<string, DashboardSession[]>()
  for (const s of [...shown.values()].sort((a, b) => a.order - b.order)) {
    const lead = s.parent === null ? undefined : shown.get(s.parent)
    const bucket = lead ? childrenOf : rootsOf
    const key = lead ? lead.id : s.nodeKey
    bucket.set(key, [...(bucket.get(key) ?? []), s])
  }
  const rows: Array<{ placed: PlacedSession; node: string }> = []
  const ringAt = new Map<string, number>()
  let y = 0
  let right = clusterX + CLUSTER_MIN_W
  for (const repo of repositories) {
    // Within the room left of the window, when there is that much.
    const clusterWidth = Math.min(clusterWidthOf(repo), Math.max(CLUSTER_MIN_W, width - clusterX))
    right = Math.max(right, clusterX + clusterWidth)
    const top = y
    let cardsBottom = top
    for (const node of repo.nodes) {
      const group = groupRows(rootsOf.get(node.key) ?? [], childrenOf)
      const depths = indentWithin(group)
      for (const session of group) {
        const depth = depths.get(session.id)!
        const x = depth * INDENT
        const center = y + CARD_H / 2
        const lead = session.parent === null ? undefined : shown.get(session.parent)
        if (lead && ringAt.has(lead.id)) {
          const px = depths.get(lead.id)! * INDENT + 20
          tree.push({ key: session.id, d: `M${px} ${ringAt.get(lead.id)! + 12} V${center - 6} Q${px} ${center} ${px + 6} ${center} H${x}` })
        }
        ringAt.set(session.id, center)
        const placed = { session, x, y, width: sessionWidth - x }
        sessions.push(placed)
        rows.push({ placed, node: session.nodeKey })
        y += CARD_H + CARD_GAP
      }
      // A branch with no group of its own (its sessions are agents of leads
      // elsewhere) takes no room in the card column; its pill is in the box.
      if (group.length) {
        cardsBottom = y - CARD_GAP
        y = cardsBottom + NODE_GAP
      }
    }
    // The box holds only its pills, stacked, centred on the repository's
    // cards and never above them; the curves reach each pill.
    const height = clusterHeightOf(repo.nodes.length)
    const clusterTop = Math.max(top, (top + cardsBottom) / 2 - height / 2)
    repo.nodes.forEach((node, i) => {
      pills.push({ key: node.key, x: clusterX + PILL_INSET, y: clusterTop + LABEL_H + i * (PILL_H + PILL_GAP), width: clusterWidth - PILL_INSET * 2 })
    })
    clusters.push({ path: repo.path, name: repo.name, branches: repo.nodes.length, x: clusterX, y: clusterTop, width: clusterWidth, height })
    y = Math.max(cardsBottom, clusterTop + height) + REPO_GAP
  }
  const pillOf = new Map(pills.map((p) => [p.key, p]))
  for (const { placed, node } of rows) {
    const pill = pillOf.get(node)!
    const y1 = placed.y + CARD_H / 2
    const y2 = pill.y + PILL_H / 2
    const x1 = sessionWidth
    const x2 = clusterX + PILL_INSET
    edges.push({ from: placed.session.id, to: node, state: placed.session.state, d: `M${x1} ${y1} C${x1 + 44} ${y1} ${x2 - 44} ${y2} ${x2} ${y2}` })
  }
  return { width: right, height: Math.max(0, y - REPO_GAP), sessions, pills, clusters, edges, tree }
}
