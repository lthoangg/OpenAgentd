/**
 * "+12 −3 since rev 3" on a transcript plan submission: how much revision
 * `revision` changed since the one the user last reviewed (``diffBase``).
 * It opens that diff in the Plan tab. Nothing shows while it loads, for the
 * first revision, or when the earlier one was not kept.
 */
import type { SessionPlan } from '@/api/types'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { usePlanRevisionsQuery } from '@/queries/usePlanRevisionsQuery'
import { diffBase, diffCounts, diffCountsLabel, showPlanChanges } from './plan-revisions'
import { usePlanRevisionDiff } from './usePlanRevisionDiff'

export function PlanRevisionDelta({
  sessionId,
  plan,
  revision,
  dot = false,
}: {
  sessionId: string
  plan: SessionPlan & { revision: number }
  revision: number
  /** Lead with a "·", for a place in a line of metadata. */
  dot?: boolean
}) {
  const list = usePlanRevisionsQuery(sessionId, plan.revision)
  const revisions = list.data?.revisions ?? []
  const from = diffBase(revisions, revision)
  const kept = revision === plan.revision || revisions.some((r) => r.revision === revision)
  const { lines, missing } = usePlanRevisionDiff(sessionId, plan, kept ? from : null, revision)
  if (from === null || !kept || !lines || missing) return null
  const { added, removed } = diffCounts(lines)
  return (
    <>
      {dot && <span aria-hidden="true">·</span>}
      <button
        type="button"
        onClick={() => {
          showPlanChanges(sessionId, { from, to: revision })
          dispatchAppEvent(APP_EVENTS.openPlan)
        }}
        className="shrink-0 rounded-control font-mono text-meta tabular-nums text-(--color-text-muted) underline-offset-2 hover:underline pointer-coarse:min-h-9"
        aria-label={`Show changes since revision ${from}: ${diffCountsLabel({ added, removed })}`}
      >
        <span className="text-(--color-diff-add-text)">+{added}</span> <span className="text-(--color-diff-del-text)">−{removed}</span> since rev {from}
      </button>
    </>
  )
}
