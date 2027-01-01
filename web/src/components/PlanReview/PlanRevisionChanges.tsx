/**
 * The Plan tab's Changes view: a line diff between two kept revisions of
 * the session plan (`plan-revisions`), drawn with the edit tools' diff rows.
 *
 * It opens on what changed since the user last looked (``diffBase``); the two
 * pickers compare any two kept revisions. "Changed in" names each section a
 * change is in (``plan-diff``) and jumps to it; each change block opens with
 * its section, and long unchanged runs fold. A plan saved before revisions
 * were kept says so instead of showing an empty diff.
 */
import { useId, useMemo, useState } from 'react'
import type { SessionPlan, SessionPlanRevision } from '@/api/types'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { FileDiffBody } from '@/components/ToolCall/DiffView'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { usePlanRevisionsQuery } from '@/queries/usePlanRevisionsQuery'
import { planDiffBlocks, planDiffSections, type PlanDiffBlock } from './plan-diff'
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

const PICKER_CLASS = 'h-8 rounded-control px-2 font-mono text-xs tabular-nums pointer-coarse:h-9'

/** A line under the toolbar, in the plan's column. */
function Note({ children }: { children: string }) {
  return <p className="mx-auto max-w-reading px-4 py-6 text-sm text-(--color-text-muted)">{children}</p>
}

/** The diff as blocks: a change opens with its section, a fold opens on a press. */
function PlanDiff({ blocks, idPrefix }: { blocks: PlanDiffBlock[]; idPrefix: string }) {
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set())
  return (
    <div className="overflow-hidden rounded-control border border-(--color-border-subtle) text-xs">
      {blocks.map((block, index) => {
        const body = <FileDiffBody kind="update" lines={block.lines} oldStart={block.oldStart} newStart={block.newStart} />
        if (block.kind === 'change') {
          return (
            <div key={index}>
              <p
                id={`${idPrefix}${block.id}`}
                tabIndex={-1}
                className="scroll-mt-2 border-y border-(--color-border-subtle) bg-(--bg-key) px-2 py-0.5 text-meta font-semibold text-(--color-text-muted) outline-none first:border-t-0"
              >
                {block.sections.join(', ')}
              </p>
              {body}
            </div>
          )
        }
        if (block.kind === 'context' || opened.has(index)) return <div key={index}>{body}</div>
        const n = block.lines.length
        return (
          <button
            key={index}
            type="button"
            onClick={() => setOpened((s) => new Set(s).add(index))}
            className="block w-full border-y border-dashed border-(--color-border-subtle) px-2 py-0.5 text-left text-meta text-(--color-text-muted) first:border-t-0 last:border-b-0 hover:text-(--color-text) pointer-coarse:min-h-9"
          >
            {`Show ${n} unchanged ${n === 1 ? 'line' : 'lines'}`}
          </button>
        )
      })}
    </div>
  )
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

  const { lines, oldText, newText, missing } = usePlanRevisionDiff(sessionId, plan, from, to)
  const blocks = useMemo(
    () => (lines && oldText !== null && newText !== null ? planDiffBlocks(oldText, newText, lines) : null),
    [lines, oldText, newText],
  )
  const idPrefix = useId()
  const reducedMotion = useReducedMotion() ?? false

  if (list.isPending) return <Note>Loading revisions…</Note>
  if (list.isError) return <Note>Couldn't load the plan's revisions.</Note>
  if (from === null) {
    return <Note>{to === 1 ? 'This is the first revision: there is nothing to compare yet.' : "Earlier revisions weren't kept."}</Note>
  }
  const counts = lines ? diffCounts(lines) : null
  const sections = blocks ? planDiffSections(blocks) : []
  const jumpTo = (id: string) => {
    const target = document.getElementById(`${idPrefix}${id}`)
    target?.scrollIntoView?.({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' })
    target?.focus({ preventScroll: true })
  }

  return (
    <div className="mx-auto max-w-reading px-4 py-3">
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
      {sections.length > 0 && !missing && (
        <nav aria-label="Changed sections" className="mb-2 flex flex-wrap items-center gap-1 text-xs text-(--color-text-muted)">
          <span className="mr-1">Changed in</span>
          {sections.map(({ section, id }) => (
            <button
              key={section}
              type="button"
              onClick={() => jumpTo(id)}
              className="max-w-full truncate rounded-control bg-(--bg-key) px-2 py-0.5 text-(--color-text-muted) hover:text-(--color-text) pointer-coarse:min-h-9"
            >
              {section}
            </button>
          ))}
        </nav>
      )}
      {missing ? (
        <p className="py-4 text-sm text-(--color-text-muted)">Couldn't load that revision.</p>
      ) : blocks ? (
        blocks.length > 0 ? (
          <PlanDiff key={`${from}-${to}`} blocks={blocks} idPrefix={idPrefix} />
        ) : (
          <p className="py-4 text-sm text-(--color-text-muted)">No changes between these revisions.</p>
        )
      ) : (
        <p className="py-4 text-sm text-(--color-text-muted)">Loading…</p>
      )}
    </div>
  )
}
