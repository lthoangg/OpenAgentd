/**
 * Where each piece of the Dashboard's diagram sits (pure, so it is tested
 * without a browser): sessions in a column on the left, agents indented
 * under the session that started them, tied to it by a line in the gutter;
 * one cluster per repository on the right, as wide as its longest branch row
 * (240 to 560px) and only as tall as its branch pills, stacked in the order
 * of their cards (so few curves cross) and centred on the repository's
 * cards; and the curves from each card to its own branch's pill. Row widths are estimated
 * from the text (the pill's monospace label, its tags), so the layout needs
 * no measuring pass.
 */
import { familiesOf, indentWithin, nodeLabel, type DashboardNode, type DashboardRepository, type DashboardSession } from './model'

export const CARD_H = 48
const CARD_GAP = 8
const NODE_GAP = 18
const REPO_GAP = 20
const LABEL_H = 30
const CLUSTER_PAD = 10
export const PILL_H = 36
/** Between stacked branch pills in a repository box. */
export const PILL_GAP = 6
const INDENT = 28
const CURVE_GAP = 72
const PILL_INSET = 12
export const CLUSTER_MIN_W = 240
export const CLUSTER_MAX_W = 560
/**
 * JetBrains Mono (the pill's label) and the UI font (its tags), per character
 * at the Large text size, 14px and 13px. A smaller size leaves a few pixels
 * between the name and its tags, where nobody sees them; a smaller estimate
 * cut names that had room.
 */
const MONO_CHAR = 8.4
const META_CHAR = 7.2
const ROW_GAP = 8

interface PlacedSession { session: DashboardSession; x: number; y: number; width: number }
interface PlacedPill { key: string; x: number; y: number; width: number }
interface PlacedCluster { path: string; name: string; branches: number; x: number; y: number; width: number; height: number }
export interface Edge { from: string; to: string; state: DashboardSession['state']; d: string }
interface TreeLine { key: string; d: string }

export interface DiagramLayout {
  width: number
  height: number
  sessions: PlacedSession[]
  pills: PlacedPill[]
  clusters: PlacedCluster[]
  edges: Edge[]
  tree: TreeLine[]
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

/** About how wide a branch pill's content is, as BranchPill draws it: borders, padding and its ⋯ included. */
function pillContentWidth(node: DashboardNode): number {
  const icon = !node.chat && node.branch ? 16 + ROW_GAP : 0
  const label = Math.max(54, nodeLabel(node).length * MONO_CHAR)
  const tags = pillTags(node).reduce((sum, tag) => sum + tag.text.length * META_CHAR + 16 + ROW_GAP, 0)
  const count = 18 + ROW_GAP
  // 18: two borders, 12 before the icon, 4 after the count. 4 more, so a rounded width cuts nothing.
  return Math.ceil(18 + 4 + icon + label + tags + count + 32)
}

/** A repository box's height: its title and its branch pills, stacked. */
export function clusterHeightOf(branches: number): number {
  return LABEL_H + branches * PILL_H + Math.max(0, branches - 1) * PILL_GAP + CLUSTER_PAD
}

/** A repository cluster's width: its longest branch row (or its title), within the two limits. */
function clusterWidthOf(repo: DashboardRepository): number {
  const title = repo.name.length * 7 + 16 + (repo.nodes.length > 1 ? 80 : 0)
  const rows = Math.max(0, ...repo.nodes.map((n) => pillContentWidth(n) + PILL_INSET * 2))
  return Math.round(Math.min(CLUSTER_MAX_W, Math.max(CLUSTER_MIN_W, title, rows)))
}

/** How often two curves of one repository's box cross, with its pills in this order. */
function crossings(order: DashboardNode[], centerOf: Map<string, number>): number {
  const ends = order.flatMap((node, pill) => node.sessions.map((s) => ({ card: centerOf.get(s.id)!, pill })))
  let count = 0
  ends.forEach((a, i) => { for (const b of ends.slice(i + 1)) if ((a.card - b.card) * (a.pill - b.pill) < 0) count += 1 })
  return count
}

/**
 * The branches of a box in the order of their cards: by the middle of each
 * branch's cards, then neighbours trade places while that uncrosses curves.
 * The model's own order stays when it crosses less.
 */
export function orderPills(nodes: DashboardNode[], centerOf: Map<string, number>): DashboardNode[] {
  const middle = new Map(nodes.map((n) => [n.key, n.sessions.reduce((sum, s) => sum + centerOf.get(s.id)!, 0) / Math.max(1, n.sessions.length)]))
  let best = [...nodes].sort((a, b) => middle.get(a.key)! - middle.get(b.key)!)
  let fewest = crossings(best, centerOf)
  for (let moved = true; moved && fewest > 0;) {
    moved = false
    for (let i = 0; i + 1 < best.length; i += 1) {
      const traded = [...best]
      traded[i] = best[i + 1]!
      traded[i + 1] = best[i]!
      const count = crossings(traded, centerOf)
      if (count >= fewest) continue
      best = traded
      fewest = count
      moved = true
    }
  }
  return crossings(nodes, centerOf) < fewest ? nodes : best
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
  const families = familiesOf(repositories)
  const rows: Array<{ placed: PlacedSession; node: string }> = []
  const centerOf = new Map<string, number>()
  const boxes: Array<{ repo: DashboardRepository; top: number; width: number }> = []
  let y = 0
  let right = clusterX + CLUSTER_MIN_W
  for (const repo of repositories) {
    // Within the room left of the window, when there is that much.
    const clusterWidth = Math.min(clusterWidthOf(repo), Math.max(CLUSTER_MIN_W, width - clusterX))
    right = Math.max(right, clusterX + clusterWidth)
    const top = y
    let cardsBottom = top
    for (const node of repo.nodes) {
      const group = families.get(node.key) ?? []
      const depths = indentWithin(group)
      for (const session of group) {
        const depth = depths.get(session.id)!
        const x = depth * INDENT
        const center = y + CARD_H / 2
        const leadCenter = depth > 0 && session.parent !== null ? centerOf.get(session.parent) : undefined
        if (leadCenter !== undefined) {
          // In the gutter left of the agent's card, from the lead's bottom edge, so no card hides it.
          const px = x - INDENT / 2
          tree.push({ key: session.id, d: `M${px} ${leadCenter + CARD_H / 2} V${center - 6} Q${px} ${center} ${px + 6} ${center} H${x}` })
        }
        centerOf.set(session.id, center)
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
    const clusterTop = Math.round(Math.max(top, (top + cardsBottom) / 2 - height / 2))
    boxes.push({ repo, top: clusterTop, width: clusterWidth })
    clusters.push({ path: repo.path, name: repo.name, branches: repo.nodes.length, x: clusterX, y: clusterTop, width: clusterWidth, height })
    y = Math.max(cardsBottom, clusterTop + height) + REPO_GAP
  }
  // An agent may stand under a lead of a later repository, so the pills wait for every card.
  for (const box of boxes) {
    orderPills(box.repo.nodes, centerOf).forEach((node, i) => {
      pills.push({ key: node.key, x: clusterX + PILL_INSET, y: box.top + LABEL_H + i * (PILL_H + PILL_GAP), width: box.width - PILL_INSET * 2 })
    })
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
