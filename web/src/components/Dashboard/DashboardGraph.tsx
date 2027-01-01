/**
 * The Dashboard's diagram (DESIGN.md → Overview: flat, hairlines, no shadow
 * but the peek's): session cards on the left, repository clusters with
 * branch pills on the right, and a curve from each session to its branch.
 * A working session's curve flows towards the branch (still under Reduce
 * motion), one that needs you is solid in the warning tone, one waiting is
 * dotted. Hovering a session or a pill lights its curves and dims the rest;
 * a selected pill keeps its sessions and curves lit until it is cleared.
 */
import { useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import type { DashboardActions } from './actions'
import { BranchPill } from './BranchPill'
import { layoutDiagram, type Edge } from './layout'
import type { DashboardRepository } from './model'
import { SessionCard } from './SessionCard'

const EDGE_CLASS: Record<Edge['state'], string> = {
  working: 'stroke-(--color-text-muted) [stroke-dasharray:4_5] animate-[oa-dash-flow_1.1s_linear_infinite]',
  needs_input: 'stroke-(--accent-orange-text) [stroke-width:1.75]',
  waiting: 'stroke-(--color-border-strong) [stroke-dasharray:1.5_4] [stroke-linecap:round]',
  done: 'stroke-(--color-border)',
}

export function DashboardGraph({
  repositories,
  width,
  now,
  peekId,
  onPeek,
  filter,
  onFilter,
  onFilterRepository,
  actions,
  canvasSessionId,
  selected,
  onSelect,
}: {
  repositories: DashboardRepository[]
  width: number
  now: number
  peekId: string | null
  onPeek: (id: string | null) => void
  filter: string | null
  onFilter: (key: string | null) => void
  onFilterRepository: (path: string) => void
  actions: DashboardActions
  /** The session whose canvas is open beside the Dashboard. */
  canvasSessionId: string | null
  /** The selected branch pill: its sessions lit, the rest dimmed. */
  selected: string | null
  onSelect: (key: string | null) => void
}) {
  const layout = useMemo(() => layoutDiagram(repositories, width), [repositories, width])
  const [hover, setHover] = useState<{ session?: string; node?: string } | null>(null)
  const nodeOf = useMemo(() => new Map(layout.sessions.map((p) => [p.session.id, p.session.nodeKey])), [layout.sessions])
  const lit = (session: string, node: string) => (selected ? node === selected : !hover || hover.session === session || hover.node === node)
  const dim = Boolean(selected || hover)
  const gitNode = useMemo(() => new Set(repositories.flatMap((r) => r.nodes.filter((n) => n.branch !== null && !n.chat).map((n) => n.key))), [repositories])
  return (
    <div data-dashboard-graph="" className="relative" style={{ width: layout.width, height: layout.height }}>
      {layout.clusters.map((c) => (
        <div key={c.path} data-dashboard-repository={c.name} className="absolute rounded-panel border border-(--color-border-subtle) bg-(--bg-key)" style={{ left: c.x, top: c.y, width: c.width, height: c.height }}>
          <button type="button" className="touch-hit absolute left-2 top-1.5 rounded-md px-1 py-0.5 text-xs font-semibold text-(--color-text) hover:bg-(--color-fill-hover)" onClick={() => onFilterRepository(c.path)} aria-label={`Only ${c.name}`}>
            {c.name}
          </button>
          {c.branches > 1 && <span className="absolute right-3 top-2 text-meta text-(--color-text-muted)">{c.branches} branches</span>}
        </div>
      ))}
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-visible" width={layout.width} height={layout.height}>
        {layout.tree.map((t) => <path key={t.key} d={t.d} fill="none" className="stroke-(--color-border-strong) [stroke-width:1.5]" />)}
        {layout.edges.map((e) => (
          <path
            key={e.from}
            d={e.d}
            fill="none"
            data-edge-state={e.state}
            className={cn('[stroke-width:1.5] transition-opacity duration-(--motion-fast)', EDGE_CLASS[e.state], !lit(e.from, e.to) && 'opacity-20')}
          />
        ))}
      </svg>
      {layout.sessions.map((p) => (
        <SessionCard
          key={p.session.id}
          session={p.session}
          now={now}
          git={gitNode.has(p.session.nodeKey)}
          peekOpen={peekId === p.session.id}
          onPeek={onPeek}
          highlighted={hover?.node === p.session.nodeKey}
          marked={canvasSessionId === p.session.id}
          dimmed={dim && !lit(p.session.id, p.session.nodeKey)}
          onHover={(id) => setHover(id ? { session: id, node: nodeOf.get(id) } : null)}
          actions={actions}
          className={cn('absolute hover:z-20 focus-within:z-20', peekId === p.session.id && 'z-30')}
          style={{ left: p.x, top: p.y, width: p.width }}
        />
      ))}
      {layout.pills.map((p) => {
        const node = repositories.flatMap((r) => r.nodes).find((n) => n.key === p.key)!
        return (
          <BranchPill
            key={p.key}
            node={node}
            filtered={filter === p.key}
            onFilter={onFilter}
            selected={selected === p.key}
            onSelect={onSelect}
            highlighted={hover?.node === p.key}
            dimmed={selected ? selected !== p.key : Boolean(hover) && hover?.node !== p.key}
            onHover={(key) => setHover(key ? { node: key } : null)}
            actions={actions}
            className="absolute"
            style={{ left: p.x, top: p.y, width: p.width }}
          />
        )
      })}
    </div>
  )
}
