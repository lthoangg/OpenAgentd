/**
 * Where each piece of the Dashboard's diagram sits (pure, so it is tested
 * without a browser): sessions in a column on the left, agents indented
 * under the session that started them; one cluster per repository on the
 * right, its branch pills each level with the sessions that point to it;
 * and the curves between them.
 */
import type { DashboardRepository, DashboardSession } from './model'

export const CARD_H = 48
const CARD_GAP = 8
const NODE_GAP = 18
const REPO_GAP = 20
const LABEL_H = 30
const CLUSTER_PAD = 10
export const PILL_H = 36
const INDENT = 22
const CURVE_GAP = 72
const PILL_INSET = 12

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

export function layoutDiagram(repositories: DashboardRepository[], width: number): DiagramLayout {
  const sessionWidth = Math.round(Math.min(400, Math.max(240, width * 0.44)))
  const clusterX = sessionWidth + CURVE_GAP
  const clusterWidth = Math.max(220, width - clusterX)
  const sessions: PlacedSession[] = []
  const pills: PlacedPill[] = []
  const clusters: PlacedCluster[] = []
  const edges: Edge[] = []
  const tree: TreeLine[] = []
  let y = 0
  for (const repo of repositories) {
    const top = y
    y += LABEL_H
    let bottom = y
    for (const node of repo.nodes) {
      const first = y
      // The ring's centre of the latest session at each depth, for the tree line.
      const ringAt: number[] = []
      for (const session of node.sessions) {
        const x = session.depth * INDENT
        const center = y + CARD_H / 2
        if (session.depth > 0 && ringAt[session.depth - 1] !== undefined) {
          const px = (session.depth - 1) * INDENT + 20
          tree.push({ key: session.id, d: `M${px} ${ringAt[session.depth - 1]! + 12} V${center - 6} Q${px} ${center} ${px + 6} ${center} H${x}` })
        }
        ringAt[session.depth] = center
        ringAt.length = session.depth + 1
        sessions.push({ session, x, y, width: sessionWidth - x })
        y += CARD_H + CARD_GAP
      }
      y -= CARD_GAP
      const pillY = (first + y) / 2 - PILL_H / 2
      pills.push({ key: node.key, x: clusterX + PILL_INSET, y: pillY, width: clusterWidth - PILL_INSET * 2 })
      for (const placed of sessions.slice(sessions.length - node.sessions.length)) {
        const y1 = placed.y + CARD_H / 2
        const y2 = pillY + PILL_H / 2
        const x1 = sessionWidth
        const x2 = clusterX + PILL_INSET
        edges.push({ from: placed.session.id, to: node.key, state: placed.session.state, d: `M${x1} ${y1} C${x1 + 44} ${y1} ${x2 - 44} ${y2} ${x2} ${y2}` })
      }
      bottom = Math.max(y, pillY + PILL_H)
      y = bottom + NODE_GAP
    }
    y = bottom + CLUSTER_PAD
    clusters.push({ path: repo.path, name: repo.name, branches: repo.nodes.length, x: clusterX, y: top, width: clusterWidth, height: y - top })
    y += REPO_GAP
  }
  return { width: clusterX + clusterWidth, height: Math.max(0, y - REPO_GAP), sessions, pills, clusters, edges, tree }
}
