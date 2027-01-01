/**
 * The Dashboard where the main area is narrower than 720px (an iPad held
 * upright beside its sidebar, a narrow window, a plan beside it): no curves,
 * one box per repository with its branches as headings, the ones that need
 * you first (the model already orders them so). An agent stands under the
 * session that started it and says the branch it works on when that is
 * another one. Also the phone's Dashboard (`touch`).
 */
import type { DashboardActions } from './actions'
import { BranchPill } from './BranchPill'
import { cn } from '@/lib/utils'
import { familiesOf, indentWithin, nodeLabel, type DashboardRepository } from './model'
import { SessionCard } from './SessionCard'

export function DashboardCards({
  repositories,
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
  const families = familiesOf(repositories)
  const nodeOf = new Map(repositories.flatMap((r) => r.nodes.map((n) => [n.key, n] as const)))
  return (
    <div data-dashboard-cards="" className="flex flex-col gap-2">
      {repositories.map((repo) => {
        // A branch with only agents of sessions elsewhere is named on those agents' cards.
        const nodes = repo.nodes.filter((node) => families.has(node.key))
        if (nodes.length === 0) return null
        return (
          <section key={repo.path} aria-label={repo.name} data-dashboard-repository={repo.name} className="rounded-panel border border-(--color-border-subtle) bg-(--bg-key) p-2">
            <button type="button" className="relative touch-hit rounded-md px-1 text-xs font-semibold text-(--color-text) hover:bg-(--color-fill-hover) phone:text-subhead" onClick={() => onFilterRepository(repo.path)} aria-label={`Only ${repo.name}`}>
              {repo.name}
            </button>
            {nodes.map((node, i) => {
              const family = families.get(node.key)!
              const depths = indentWithin(family)
              return (
                // Keyed by its checkout, known from the start: `node.key` names the
                // branch once the checkout's status answers, and a new key would draw
                // the cards again under a finger or a focused card.
                <div key={node.checkout} className={cn('flex flex-col gap-2', i > 0 && 'mt-3')}>
                  <BranchPill node={node} plain filtered={filter === node.key} onFilter={onFilter} selected={selected === node.key} onSelect={onSelect} dimmed={selected !== null && selected !== node.key} actions={actions} touch={touch} />
                  {family.map((session) => {
                    const own = nodeOf.get(session.nodeKey)!
                    return (
                      <SessionCard
                        key={session.id}
                        session={session}
                        git={own.branch !== null && !own.chat}
                        elsewhere={own === node ? null : [own.repository !== repo.path && own.repositoryName, nodeLabel(own)].filter(Boolean).join(' ')}
                        peekOpen={peekId === session.id}
                        marked={canvasSessionId === session.id}
                        dimmed={selected !== null && selected !== session.nodeKey}
                        onPeek={onPeek}
                        actions={actions}
                        touch={touch}
                        className={peekId === session.id ? 'relative z-30' : 'relative'}
                        style={{ marginLeft: depths.get(session.id)! * 24 }}
                      />
                    )
                  })}
                </div>
              )
            })}
          </section>
        )
      })}
    </div>
  )
}
