/**
 * A plan waiting for approval, in the composer's place (gallery page 2): the
 * plan opens in the canvas, and the composer holds today's three answers:
 * Reply in chat, Approve, and Approve and keep going with the real turn
 * count (which starts the goal). ⌘↵ approves, ⌘⇧↵ approves and keeps going.
 * Plan's amber marks it. Comments are made by selecting text in the plan;
 * while some wait (in the plan or the chat box), Approve waits for them.
 */
import { Button } from '@/components/ui/button'
import { NeedFrame } from '@/components/composer/NeedFrame'
import { useIsPhone } from '@/hooks/use-is-phone'
import { usePlatform } from '@/hooks/use-platform'
import { formatChord } from '@/lib/keyboard/chord'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { usePlanReviewDraft } from './plan-comments'
import { UNSENT_COMMENTS_HINT, usePlanCommentsInChat } from './plan-comments-in-chat'
import { usePlanDecision } from './usePlanDecision'

/** The plan's first heading, its name. */
export function planTitle(content: string | undefined): string | null {
  const match = content?.match(/^#\s+(.+?)\s*#*\s*$/m)
  return match?.[1] ?? null
}

function keepGoingHint(os: Parameters<typeof formatChord>[1], keepGoing: boolean): string {
  const yes = `${formatChord({ key: 'Enter', mod: true }, os)} approves`
  return keepGoing ? `${yes} · ${formatChord({ key: 'Enter', mod: true, shift: true }, os)} keeps going` : yes
}

export function ComposerPlanReview({ onReply }: { onReply: () => void }) {
  const isPhone = useIsPhone()
  const { os } = usePlatform()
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
  const keepGoing = decision.canKeepGoing ? () => { if (!blocked) decision.approveAs(true) } : undefined
  return (
    <NeedFrame
      tone="plan"
      caption={review.planRevision != null ? `Plan ready · revision ${review.planRevision}` : 'Plan ready'}
      title={planTitle(plan?.content) ?? 'A plan to review'}
      hint={unsent > 0
        ? UNSENT_COMMENTS_HINT
        : decision.error ?? (isPhone ? null : keepGoingHint(os, Boolean(keepGoing)))}
      onYes={approve}
      onKeepGoing={keepGoing}
      actions={(
        <>
          {isPhone && (
            <Button type="button" size="sm" variant="quiet" onClick={() => dispatchAppEvent(APP_EVENTS.openPlan)}>View plan</Button>
          )}
          <Button type="button" size="sm" variant="quiet" onClick={onReply}>Reply in chat</Button>
          <Button type="button" size="sm" variant={keepGoing ? 'secondary' : 'primary'} disabled={blocked} onClick={approve}>Approve</Button>
          {keepGoing && (
            <Button type="button" size="sm" variant="primary" disabled={blocked} onClick={keepGoing}>{decision.keepGoingLabel}</Button>
          )}
        </>
      )}
    />
  )
}
