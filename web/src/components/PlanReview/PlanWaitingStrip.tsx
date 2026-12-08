/**
 * A plan waiting for approval, as one line above the chat composer:
 * "Needs you · plan rev N · <title>" and **Open plan**. The decision lives
 * with the plan (the Plan tab's footer and its ⌘↵ / ⌘⇧↵), so the strip
 * answers nothing and the composer stays a composer for replies. It steps
 * aside while the Plan tab is on screen, and waits for the plan to load so
 * it arrives with its title (``usePlanLoadedFor``).
 */
import { Button } from '@/components/ui/button'
import { usePlanLoadedFor } from '@/components/composer/useComposerNeed'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { planTitle } from '@/lib/plan'
import { planReviewLabel } from '@/lib/status'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { usePlanLinkHost, usePlanSurface } from './plan-surface'

export function PlanWaitingStrip() {
  const sessionId = useAgentStore((s) => s.sessionId)
  const pending = useAgentStore(openQuestion)
  const review = pending?.kind === 'plan_review' && pending.sessionId === sessionId ? pending : null
  const tabShown = usePlanSurface((s) => s.tabShown)
  const loaded = usePlanLoadedFor(review?.id ?? null)
  if (!review || tabShown || !loaded) return null
  return <PlanLink revision={review.planRevision} sessionId={sessionId} />
}

function PlanLink({ revision, sessionId }: { revision: number | null | undefined; sessionId: string | null }) {
  usePlanLinkHost()
  const { data } = useSessionPlanQuery(sessionId)
  const title = planTitle(data?.plan?.content ?? '')
  return (
    <div role="status" data-plan-waiting="" className="flex min-w-0 items-center gap-1.5 px-1 pb-1.5 text-xs">
      <span className="shrink-0 text-(--accent-orange-text)">{planReviewLabel(revision)}</span>
      {title && (
        <>
          <span aria-hidden="true" className="shrink-0 text-(--color-text-muted)">·</span>
          <span className="min-w-0 truncate text-(--color-text)" title={title}>{title}</span>
        </>
      )}
      <Button type="button" size="xs" variant="quiet" className="ml-auto shrink-0" onClick={() => dispatchAppEvent(APP_EVENTS.openPlan)}>
        Open plan
      </Button>
    </div>
  )
}
