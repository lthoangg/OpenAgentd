/**
 * A plan waiting for approval, as one line above the chat composer:
 * "Needs you · plan rev N · <title>", **Open plan** and **Approve** (in the
 * words the Plan tab uses, so Keep going is never behind a bare
 * "Approve"). Comments and Keep going's turns live with the plan, so the
 * composer stays a composer for replies. It shows while the submitted plan
 * waits and no turn runs (``usePlanReview``), and steps aside while the
 * Plan tab is on screen. A phone offers **Open plan** alone: the plan is
 * approved where it is read, in the Plan page's own answers
 * (``PlanPhoneAnswers``).
 */
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { planTitle } from '@/lib/plan'
import { planReviewLabel } from '@/lib/status'
import { useAgentStore } from '@/stores/useAgentStore'
import { usePlanReviewDraft } from './plan-comments'
import { UNSENT_COMMENTS_HINT, usePlanCommentsInChat } from './plan-comments-in-chat'
import { usePlanReview, type PlanReviewTarget } from './plan-review-state'
import { usePlanLinkHost, usePlanSurface } from './plan-surface'
import { usePlanDecision } from './usePlanDecision'

export function PlanWaitingStrip() {
  const sessionId = useAgentStore((s) => s.sessionId)
  const { plan, target, waiting } = usePlanReview(sessionId)
  const tabShown = usePlanSurface((s) => s.tabShown)
  const phone = useIsPhone()
  if (!plan || !target || !waiting || tabShown) return null
  return <PlanLink target={target} title={planTitle(plan.content)} doneWhen={plan.done_when} phone={phone} />
}

function PlanLink({ target, title, doneWhen, phone }: { target: PlanReviewTarget; title: string | null; doneWhen: string | null | undefined; phone: boolean }) {
  usePlanLinkHost()
  const decision = usePlanDecision({ review: target, doneWhen })
  // Comments waiting in the composer or still in the Plan tab are sent or
  // removed before approving, as the tab's own Approve asks.
  const commentsInChat = usePlanCommentsInChat((s) => s.block?.comments.length ?? 0)
  const draft = usePlanReviewDraft(target.id)
  const unsent = commentsInChat + draft.comments.length + (draft.composer?.text.trim() ? 1 : 0)
  const revision = target.revision
  return (
    <div className="@container min-w-0">
      <div role="status" data-plan-waiting="" className="flex min-w-0 items-center gap-1.5 px-1 pb-1.5 text-xs">
        <span className="shrink-0 text-(--accent-orange-text)">{planReviewLabel(revision)}</span>
        {/* The title only where it has room: beside Approve it would squeeze to a stray "·". */}
        {title && (
          <>
            <span aria-hidden="true" className={cn('shrink-0 text-(--color-text-muted)', !phone && 'hidden @md:inline')}>·</span>
            <span className={cn('min-w-0 truncate text-(--color-text)', !phone && 'hidden @md:inline')} title={title}>{title}</span>
          </>
        )}
        <Button type="button" size="xs" variant={phone ? 'primary' : 'quiet'} className="ml-auto shrink-0" onClick={() => dispatchAppEvent(APP_EVENTS.openPlan)}>
          Open plan
        </Button>
        {!phone && <Button
          type="button"
          size="xs"
          variant="primary"
          className="shrink-0"
          title={decision.error ?? (unsent > 0 ? UNSENT_COMMENTS_HINT : undefined)}
          aria-label={decision.approveLabel}
          disabled={decision.submitting || unsent > 0}
          onClick={decision.approve}
        >
          {decision.onlyKeepGoing ? (
            <>
              {/* "Keep going (N turns)" below 28rem, so the strip keeps to one row on a phone. */}
              <span className="@md:hidden">{decision.approveLabel.replace(/^Approve and keep going/, 'Keep going')}</span>
              <span className="hidden @md:inline">{decision.approveLabel}</span>
            </>
          ) : (
            decision.approveLabel
          )}
        </Button>}
      </div>
    </div>
  )
}
