/**
 * Picks what stands in the composer's place (``useComposerNeed``): the open
 * question or the run's stopping error. "Reply in chat" on either brings the
 * composer back for that need; the next need (a new id) takes the place
 * again. A plan to approve never takes it: its decision is in the Plan tab,
 * and ``PlanWaitingStrip`` above the composer opens it.
 */
import { useState } from 'react'
import { PinnedQuestion } from '../AskUser'
import { ComposerError } from '../ErrorNotice'
import type { ComposerNeed } from '../composer/useComposerNeed'

export function useNeedReply(need: ComposerNeed | null) {
  const [repliedTo, setRepliedTo] = useState<string | null>(null)
  const shown = need !== null && need.kind !== 'plan' && repliedTo !== need.id ? need : null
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
      return null
    case 'error':
      return <ComposerError message={need.message} detail={need.detail} onRetry={onRetry} onSwitchModel={onSwitchModel} onReply={onReply} />
  }
}
