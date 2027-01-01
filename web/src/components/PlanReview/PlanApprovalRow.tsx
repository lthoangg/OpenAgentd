/**
 * The user's approval of a plan in the transcript: the message the approve
 * route sends (``extra.plan_decision``, ``plan::decision``) drawn as one
 * compact line on the user's side, "Approved · plan revision 4", instead of
 * the instruction text the agent reads. It opens the plan.
 */
import { Check } from 'lucide-react'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { formatFullDateTime, formatMessageTime } from '@/utils/format'

export interface PlanDecision {
  decision: 'approve' | 'changes'
  revision: number
  keepGoing: boolean
}

/** The decision a user message carries, if it is one. */
export function planDecisionOf(extra: Record<string, unknown> | undefined | null): PlanDecision | null {
  const raw = extra?.plan_decision
  if (!raw || typeof raw !== 'object') return null
  const { decision, revision, keep_going: keepGoing } = raw as { decision?: unknown; revision?: unknown; keep_going?: unknown }
  if ((decision !== 'approve' && decision !== 'changes') || typeof revision !== 'number') return null
  return { decision, revision, keepGoing: keepGoing === true }
}

export function PlanApprovalRow({ revision, keepGoing, timestamp }: { revision: number; keepGoing: boolean; timestamp?: Date }) {
  return (
    <div data-plan-approval="" className="my-2 flex justify-end">
      <button
        type="button"
        onClick={() => dispatchAppEvent(APP_EVENTS.openPlan)}
        title={timestamp ? `${formatFullDateTime(timestamp)} · Open plan` : 'Open plan'}
        className="inline-flex min-h-8 max-w-full items-center gap-2 rounded-control bg-(--bg-key) px-3 text-xs text-(--color-text) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-key-hover) focus-visible:outline-offset-2 pointer-coarse:min-h-10"
      >
        <Check size={12} aria-hidden="true" className="shrink-0 text-(--accent-green-text)" />
        <span className="min-w-0 truncate">
          Approved · plan revision <span className="font-mono tabular-nums">{revision}</span>
          {keepGoing && ' · keep going'}
        </span>
        {timestamp && <span className="shrink-0 font-mono text-meta tabular-nums text-(--color-text-muted)">{formatMessageTime(timestamp)}</span>}
      </button>
    </div>
  )
}
