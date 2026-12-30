/**
 * Picks what stands in the composer's place (``useComposerNeed``): a tool
 * call waiting for approval, the open question or the run's stopping error. "Reply in chat" on either brings the
 * composer back for that need; the next need (a new id) takes the place
 * again. A plan to approve never takes it: its decision is in the Plan tab,
 * and ``PlanWaitingStrip`` above the composer opens it.
 */
import { create } from 'zustand'
import { PinnedQuestion } from '../AskUser'
import { useAgentStore } from '@/stores/useAgentStore'
import { useOpenApproval } from '@/stores/useApprovalStore'
import { ComposerError } from '../ErrorNotice'
import { useComposerNeed, type ComposerNeed } from '../composer/useComposerNeed'
import { lazySurface } from '@/lib/lazy-surface'

const ApprovalCard = lazySurface(() => import('../Approval/ApprovalCard'), 'ApprovalCard')

/** The need "Reply in chat" set aside: shared, so the transcript knows when the box is back. */
const useRepliedTo = create<{ id: string | null; set: (id: string | null) => void }>((set) => ({ id: null, set: (id) => set({ id }) }))

export function useNeedReply(need: ComposerNeed | null) {
  const repliedTo = useRepliedTo((s) => s.id)
  const setRepliedTo = useRepliedTo((s) => s.set)
  const shown = need !== null && repliedTo !== need.id ? need : null
  return {
    shown,
    reply: () => setRepliedTo(need?.id ?? null),
    /** The need takes the composer's place again (a cancelled steer). */
    showAgain: () => setRepliedTo(null),
  }
}

/**
 * The stopping error the composer shows now, or `undefined`: the transcript
 * leaves it out until "Reply in chat" gives the box back, then shows it.
 */
export function useComposerErrorId(): string | undefined {
  const shown = useNeedReply(useComposerNeed()).shown
  return shown?.kind === 'error' ? shown.id : undefined
}

export function ComposerNeedSlot({ need, onReply, onRetry, onSwitchModel }: {
  need: ComposerNeed
  onReply: () => void
  onRetry?: () => void
  onSwitchModel?: () => void
}) {
  switch (need.kind) {
    case 'approval':
      return <OpenApproval onReply={onReply} />
    case 'question':
      return <PinnedQuestion onReply={onReply} />
    case 'error':
      return (
        <ComposerError
          message={need.message}
          detail={need.detail}
          copyText={need.copyText}
          switchFirst={need.switchFirst}
          resetsAt={need.resetsAt}
          onRetry={onRetry}
          onSwitchModel={onSwitchModel}
          onReply={onReply}
        />
      )
  }
}

function OpenApproval({ onReply }: { onReply: () => void }) {
  const sessionId = useAgentStore((s) => s.sessionId)
  const card = useOpenApproval(sessionId)
  return card ? <ApprovalCard key={card.approvalId} card={card} onReply={onReply} /> : null
}
