/**
 * The Dashboard where the main area is narrower than 720px (an iPad held
 * upright beside its sidebar, a narrow window): no curves, one card per
 * repository + branch with its sessions inside, the ones that need you
 * first (the model already orders them so). Also the phone's Dashboard
 * (`touch`).
 */
import type { DashboardActions } from './actions'
import { BranchPill } from './BranchPill'
import { indentWithin, type DashboardRepository } from './model'
import { SessionCard } from './SessionCard'

export function DashboardCards({
  repositories,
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
  touch = false,
}: {
  repositories: DashboardRepository[]
  now: number
  peekId: string | null
  onPeek: (id: string | null) => void
  filter: string | null
  onFilter: (key: string | null) => void
  onFilterRepository: (path: string) => void
  actions: DashboardActions
  /** The session whose canvas is open beside the Dashboard. */
  canvasSessionId: string | null
  selected: string | null
  onSelect: (key: string | null) => void
  /** A phone: tap and long press, no menus or peek (SessionCard, BranchPill). */
  touch?: boolean
}) {
  const nodes = repositories.flatMap((repo) => repo.nodes.map((node) => ({ repo, node, depths: indentWithin(node.sessions) })))
  return (
    <div data-dashboard-cards="" className="flex flex-col gap-2.5">
      {nodes.map(({ repo, node, depths }) => (
        // Keyed by its checkout, known from the start: `node.key` names the
        // branch once the checkout's status answers, and a new key would draw
        // the cards again under a finger or a focused card.
        <section key={node.checkout} aria-label={`${repo.name}, ${node.branch ?? repo.name}`} className="rounded-panel border border-(--color-border-subtle) bg-(--bg-key) p-2">
          <button type="button" className="relative touch-hit mb-1.5 rounded-md px-1 text-xs font-semibold text-(--color-text) hover:bg-(--color-fill-hover) phone:text-subhead" onClick={() => onFilterRepository(repo.path)} aria-label={`Only ${repo.name}`}>
            {repo.name}
          </button>
          <BranchPill node={node} filtered={filter === node.key} onFilter={onFilter} selected={selected === node.key} onSelect={onSelect} dimmed={selected !== null && selected !== node.key} actions={actions} touch={touch} />
          <div className="mt-1.5 flex flex-col gap-1.5">
            {node.sessions.map((session) => (
              <SessionCard
                key={session.id}
                session={session}
                now={now}
                git={node.branch !== null && !node.chat}
                // No lines tie an agent to a lead on another branch: it names its lead.
                leadTitle={session.parent !== null && depths.get(session.id) === 0 ? session.parentTitle : null}
                peekOpen={peekId === session.id}
                marked={canvasSessionId === session.id}
                dimmed={selected !== null && selected !== node.key}
                onPeek={onPeek}
                actions={actions}
                touch={touch}
                className={peekId === session.id ? 'relative z-30' : 'relative'}
                style={{ marginLeft: depths.get(session.id)! * 16 }}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
