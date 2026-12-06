/**
 * Picks what stands in the composer's place (``useComposerNeed``): the open
 * question, the plan to approve, or the run's stopping error. "Reply in
 * chat" on any of them brings the composer back for that need; the next
 * need (a new id) takes the place again.
 */
import { useState } from 'react'
import { PinnedQuestion } from '../AskUser'
import { ComposerError } from '../ErrorNotice'
import { ComposerPlanReview } from '../PlanReview/ComposerPlanReview'
import type { ComposerNeed } from '../composer/useComposerNeed'

export function useNeedReply(need: ComposerNeed | null) {
  const [repliedTo, setRepliedTo] = useState<string | null>(null)
  const shown = need !== null && repliedTo !== need.id ? need : null
  return {
    shown,
    reply: () => setRepliedTo(need?.id ?? null),
    /** The need takes the composer's place again (a cancelled steer). */
    showAgain: () => setRepliedTo(null),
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
