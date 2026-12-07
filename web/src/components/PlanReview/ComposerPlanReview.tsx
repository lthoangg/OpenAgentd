/**
 * A plan waiting for approval, in the composer's place (gallery page 2).
 * One place answers at a time (``plan-surface``):
 *
 * - While the Plan tab is on screen beside the chat, the tab's footer holds
 *   the answers, and this shrinks to one line naming it and the keys.
 * - Otherwise this is the decision: Open plan, Reply in chat, then
 *   ``PlanApproveButtons`` (Approve, and Approve and keep going with the
 *   real turn count, which starts the goal).
 *
 * Either way ⌘↵ approves and ⌘⇧↵ approves and keeps going.
 * Plan's amber marks it. Comments are made by selecting text in the plan;
 * while some wait (in the plan or the chat box), Approve waits for them.
 */
import { Button } from '@/components/ui/button'
import { NeedFrame } from '@/components/composer/NeedFrame'
import { useIsPhone } from '@/hooks/use-is-phone'
import { usePlatform, type OS } from '@/hooks/use-platform'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { formatChord } from '@/lib/keyboard/chord'
import { planReviewLabel } from '@/lib/status'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { usePlanReviewDraft } from './plan-comments'
import { UNSENT_COMMENTS_HINT, usePlanCommentsInChat } from './plan-comments-in-chat'
import { PlanApproveButtons, planApprovalKeysHint } from './PlanApproveButtons'
import { planAnswerPlace, usePlanCardHost, usePlanSurface } from './plan-surface'
import { usePlanDecision } from './usePlanDecision'

/** The plan's first heading, its name. */
export function planTitle(content: string | undefined): string | null {
  const match = content?.match(/^#\s+(.+?)\s*#*\s*$/m)
  return match?.[1] ?? null
}

/** The one line left in the composer while the Plan tab answers: "Needs you · plan rev 2 · open in the canvas · ⌘↵ Approve · ⌘⇧↵ Keep going". */
export function planInCanvasLine(revision: number | null | undefined, os: OS, canKeepGoing: boolean): string {
  const approve = `${formatChord({ key: 'Enter', mod: true }, os)} Approve`
  const keepGoing = `${formatChord({ key: 'Enter', mod: true, shift: true }, os)} Keep going`
  return [planReviewLabel(revision), 'open in the canvas', approve, ...(canKeepGoing ? [keepGoing] : [])].join(' · ')
}

export function ComposerPlanReview({ onReply }: { onReply: () => void }) {
  usePlanCardHost()
  const isPhone = useIsPhone()
  const { os } = usePlatform()
  const tabAnswers = usePlanSurface((s) => planAnswerPlace(s) === 'tab')
  const sessionId = useAgentStore((s) => s.sessionId)
  const pending = useAgentStore(openQuestion)
  const review = pending?.kind === 'plan_review' && pending.sessionId === sessionId ? pending : null
  const { data } = useSessionPlanQuery(sessionId)
  const plan = data?.plan ?? null
  const decision = usePlanDecision({ review, doneWhen: plan?.done_when })
  const commentsInChat = usePlanCommentsInChat((s) => s.block?.comments.length ?? 0)
  // Comments still in the Plan tab wait too: approving would drop them.
  const commentsInPlan = usePlanReviewDraft(review?.id ?? null).comments.length
  if (!review) return null
  const unsent = commentsInChat + commentsInPlan
  const blocked = decision.submitting || unsent > 0
  const approve = () => { if (!blocked) decision.approveAs(false) }
  const keepGoing = decision.canKeepGoing
    ? () => { if (!blocked && decision.keepGoingTurnsProblem === null) decision.approveAs(true) }
    : undefined
  const caption = planReviewLabel(review.planRevision)
  if (tabAnswers) {
    // The Plan tab beside the chat answers; this only says so, and keeps the keys.
    const line = unsent > 0 ? UNSENT_COMMENTS_HINT : decision.error ?? planInCanvasLine(review.planRevision, os, decision.canKeepGoing)
    return (
      <NeedFrame
        tone="plan"
        label={caption}
        className="py-2.5"
        hint={<span data-plan-in-canvas="">{line}</span>}
        onYes={approve}
        onKeepGoing={keepGoing}
      />
    )
  }
  return (
    <NeedFrame
      tone="plan"
      caption={caption}
      title={planTitle(plan?.content) ?? 'A plan to review'}
      hint={unsent > 0
        ? UNSENT_COMMENTS_HINT
        : decision.error ?? (isPhone ? null : planApprovalKeysHint(os, decision.canKeepGoing))}
      onYes={approve}
      onKeepGoing={keepGoing}
      actions={(
        <>
          <Button type="button" size="sm" variant="quiet" onClick={() => dispatchAppEvent(APP_EVENTS.openPlan)}>Open plan</Button>
          <Button type="button" size="sm" variant="quiet" onClick={onReply}>Reply in chat</Button>
          {/* The Plan tab's two answers, in its words and order. */}
          <PlanApproveButtons decision={decision} blocked={blocked} layout={isPhone ? 'card-phone' : 'card'} />
        </>
      )}
    />
  )
}
