/**
 * Picks what stands in the composer's place (``useComposerNeed``): the open
 * question, the plan to approve, or the run's stopping error. "Reply in
 * chat" on any of them brings the composer back for that need; the next
 * need (a new id) takes the place again. A plan also gives the box back
 * while its comments wait there, or once the Plan tab's Reply in chat chose
 * the box for it (``replyToPlanInChat``).
 */
import { useState } from 'react'
import { PinnedQuestion } from '../AskUser'
import { ComposerError } from '../ErrorNotice'
import { ComposerPlanReview } from '../PlanReview/ComposerPlanReview'
import { usePlanCommentsInChat } from '../PlanReview/plan-comments-in-chat'
import type { ComposerNeed } from '../composer/useComposerNeed'

export function useNeedReply(need: ComposerNeed | null) {
  const [repliedTo, setRepliedTo] = useState<string | null>(null)
  const commentsWaiting = usePlanCommentsInChat((s) => s.block !== null)
  const repliedFromTab = usePlanCommentsInChat((s) => s.repliedReview)
  const shown = need !== null && repliedTo !== need.id && !(need.kind === 'plan' && (commentsWaiting || repliedFromTab === need.id)) ? need : null
  return {
    shown,
    reply: () => setRepliedTo(need?.id ?? null),
    /** The need takes the composer's place again (a cancelled steer). */
    showAgain: () => {
      setRepliedTo(null)
      if (need?.kind === 'plan' && usePlanCommentsInChat.getState().repliedReview === need.id) usePlanCommentsInChat.setState({ repliedReview: null })
    },
  }
}

export function ComposerNeedSlot({ need, onReply, onRetry, onSwitchModel }: {
  need: ComposerNeed
  onReply: () => void
  onRetry?: () => void
  onSwitchModel?: () => void
}) {
  switch (need.kind) {
    case 'question':
      return <PinnedQuestion onReply={onReply} />
    case 'plan':
      return <ComposerPlanReview onReply={onReply} />
    case 'error':
      return <ComposerError message={need.message} detail={need.detail} onRetry={onRetry} onSwitchModel={onSwitchModel} onReply={onReply} />
  }
}
