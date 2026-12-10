/**
 * The Plan tab's Changes view: a line diff between two kept revisions of
 * the session plan (`plan-revisions`), drawn with the edit tools' diff rows.
 *
 * It opens on what changed since the user last looked (``diffBase``); the two
 * pickers compare any two kept revisions. A plan saved before revisions were
 * kept says so instead of showing an empty diff.
 */
import type { SessionPlan, SessionPlanRevision } from '@/api/types'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { FileDiffBody } from '@/components/ToolCall/DiffView'
import { usePlanRevisionsQuery } from '@/queries/usePlanRevisionsQuery'
import { diffBase, diffCounts, diffCountsLabel, type PlanChangesRange } from './plan-revisions'
import { usePlanRevisionDiff } from './usePlanRevisionDiff'

const AUTHOR: Record<SessionPlanRevision['author'], string> = {
  agent: 'agent',
  user: 'you',
  outside: 'edited outside',
}

function revisionLabel(revision: number, meta: SessionPlanRevision | undefined): string {
  if (!meta) return `rev ${revision}`
  const mark = meta.approved ? ' · approved' : meta.submitted ? ' · submitted' : ''
  return `rev ${revision} · ${AUTHOR[meta.author]}${mark}`
}

const PICKER_CLASS = 'h-7 rounded-control px-2 font-mono text-xs tabular-nums pointer-coarse:h-9'

/** A line under the toolbar, in the plan's column. */
function Note({ children }: { children: string }) {
  return <p className="mx-auto max-w-3xl px-4 py-6 text-sm text-(--color-text-muted)">{children}</p>
}

export function PlanRevisionChanges({
  sessionId,
  plan,
  range,
  onRange,
}: {
  sessionId: string
  plan: SessionPlan & { revision: number }
  range: PlanChangesRange
  onRange: (range: PlanChangesRange) => void
}) {
  const current = plan.revision
  const list = usePlanRevisionsQuery(sessionId, current)
  const kept = list.data?.revisions ?? []
  const byRevision = new Map(kept.map((r) => [r.revision, r]))
  const choices = [...new Set([...kept.map((r) => r.revision), current])].sort((a, b) => a - b)
  const to = range.to !== null && choices.includes(range.to) ? range.to : current
  const from = range.from !== null && range.from < to && choices.includes(range.from) ? range.from : diffBase(kept, to)

  const { lines, missing } = usePlanRevisionDiff(sessionId, plan, from, to)

  if (list.isPending) return <Note>Loading revisions…</Note>
  if (list.isError) return <Note>Couldn't load the plan's revisions.</Note>
  if (from === null) {
    return <Note>{to === 1 ? 'This is the first revision: there is nothing to compare yet.' : "Earlier revisions weren't kept."}</Note>
  }
  const counts = lines ? diffCounts(lines) : null

  return (
    <div className="mx-auto max-w-3xl px-4 py-3">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-(--color-text-muted)">
        <span>Changes since</span>
        <Dropdown
          value={String(from)}
          onValueChange={(v) => onRange({ from: Number(v), to })}
          renderValue={(v) => `rev ${v}`}
          trigger={`rev ${from}`}
          aria-label="Compare from revision"
          className={PICKER_CLASS}
          panelClassName="w-56"
        >
          {choices.filter((n) => n < to).reverse().map((n) => (
            <DropdownItem key={n} value={String(n)}>{revisionLabel(n, byRevision.get(n))}</DropdownItem>
          ))}
        </Dropdown>
        <span>to</span>
        <Dropdown
          value={String(to)}
          onValueChange={(v) => onRange({ from, to: Number(v) })}
          renderValue={(v) => (Number(v) === current ? `rev ${v} (current)` : `rev ${v}`)}
          trigger={`rev ${to}`}
          aria-label="Compare to revision"
          className={PICKER_CLASS}
          panelClassName="w-56"
        >
          {choices.filter((n) => n > from).reverse().map((n) => (
            <DropdownItem key={n} value={String(n)}>{revisionLabel(n, byRevision.get(n))}</DropdownItem>
          ))}
        </Dropdown>
        {counts && (
          <span className="ml-auto font-mono tabular-nums" aria-label={diffCountsLabel(counts)}>
            <span className="text-(--color-diff-add-text)">+{counts.added}</span>{' '}
            <span className="text-(--color-diff-del-text)">−{counts.removed}</span>
          </span>
        )}
      </div>
      {missing ? (
        <p className="py-4 text-sm text-(--color-text-muted)">Couldn't load that revision.</p>
      ) : lines ? (
        <div className="overflow-hidden rounded-control border border-(--color-border-subtle) text-xs">
          <FileDiffBody kind="update" lines={lines} />
        </div>
      ) : (
        <p className="py-4 text-sm text-(--color-text-muted)">Loading…</p>
      )}
    </div>
  )
}
