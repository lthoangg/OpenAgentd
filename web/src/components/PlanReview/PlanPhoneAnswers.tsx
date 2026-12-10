/**
 * A phone's answers to a plan (mockups/mobile.html, section 4): two
 * full-width 44px buttons at the bottom, under the thumb.
 *
 * - Left: Send the comments from the plan ("Send comment", "Send 3
 *   comments"); with none, Reply in chat. Moving comments to the chat box is
 *   the plan's ⋯ menu then.
 * - Right: Approve, a split button. Its main part answers in one tap (the
 *   plain Approve, or Keep going when Settings → Sessions' "Keep going after
 *   approval" makes it the only answer); its ⌄ is a 44px target of its own
 *   that opens a sheet with the answers (only Keep going in that case), and
 *   the turns Keep going gets under its row.
 *   A whole-button menu would make every approval two taps, so the split
 *   keeps the common answer one tap and the rarer one two.
 *
 * Why Approve waits (comments to send, edits to save) is its own
 * description: the hint line that used to sit over the deck is gone.
 */
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { KeepGoingTurns } from './KeepGoingControl'
import type { PlanDecision } from './usePlanDecision'

/**
 * A phone answer: Apple's 44px at every text size (the bar's two halves are
 * one height, and the primary's floor is 44px anyway), the phone's subhead
 * words.
 */
const ANSWER = 'h-11 phone:text-subhead'

export function PlanPhoneAnswers({
  decision,
  blockedBy,
  unsent,
  onSend,
  onReplyInChat,
  onApprove,
}: {
  decision: PlanDecision
  /** Why Approve waits, if it does. */
  blockedBy: string | null
  /** Comments written here and not sent. */
  unsent: number
  /** Send the comments from the plan; absent where the host cannot post (Reply in chat takes them then). */
  onSend?: () => void
  /** Move the comments to the chat box; with none, only go there. */
  onReplyInChat?: () => void
  /** Before answering (the keyboard goes down). */
  onApprove?: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const busy = decision.submitting
  const answer = (andKeepGoing: boolean) => {
    if (blockedBy || busy) return
    onApprove?.()
    decision.approveAs(andKeepGoing)
  }
  const sends = unsent > 0 && onSend !== undefined
  const keepGoingMain = decision.onlyKeepGoing
  return (
    <>
      {/* Not a ``data-review-deck``: that compact deck holds its buttons to 36px (index.css). */}
      <div data-plan-answers="" className="flex w-full min-w-0 items-stretch gap-2">
        {sends ? (
          <Button
            type="button"
            variant="secondary"
            className={cn(ANSWER, 'min-w-0 flex-1')}
            aria-label={`Send ${unsent} ${unsent === 1 ? 'comment' : 'comments'} to the agent`}
            disabled={busy}
            onClick={onSend}
          >
            <span className="truncate">{unsent === 1 ? 'Send comment' : `Send ${unsent} comments`}</span>
          </Button>
        ) : (
          <Button
            type="button"
            variant="secondary"
            className={cn(ANSWER, 'min-w-0 flex-1')}
            title="Write what should change in the chat box"
            disabled={busy || !onReplyInChat}
            onClick={onReplyInChat}
          >
            <span className="truncate">{unsent > 0 ? `Reply in chat (${unsent})` : 'Reply in chat'}</span>
          </Button>
        )}
        <span className="flex min-w-0 flex-1 items-stretch gap-px">
          <Button
            type="button"
            variant="primary"
            className={cn(ANSWER, 'min-w-0 flex-1', decision.canKeepGoing && 'rounded-r-none')}
            // The words fit half a phone; the name keeps the whole answer.
            aria-label={keepGoingMain ? decision.keepGoingLabel : undefined}
            aria-description={blockedBy ?? undefined}
            disabled={Boolean(blockedBy) || busy || (keepGoingMain && decision.keepGoingTurnsProblem !== null)}
            onClick={() => answer(keepGoingMain)}
          >
            <span className="truncate">{keepGoingMain ? 'Keep going' : 'Approve'}</span>
          </Button>
          {decision.canKeepGoing && (
            <Button
              type="button"
              variant="primary"
              className={cn(ANSWER, 'w-11 rounded-l-none px-0')}
              aria-label="More ways to approve"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              // Both answers wait with Approve, so its ⌄ does too.
              disabled={busy || Boolean(blockedBy)}
              onClick={() => setMenuOpen(true)}
            >
              <ChevronDown aria-hidden="true" className="size-4" />
            </Button>
          )}
        </span>
      </div>
      {decision.canKeepGoing && (
        <ActionSheet
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          title="Approve the plan"
          description={blockedBy ?? decision.keepGoingTurnsProblem ?? decision.keepGoingHint}
          items={[
            ...(keepGoingMain ? [] : [{ id: 'approve', label: 'Approve', disabled: Boolean(blockedBy), run: () => answer(false) }]),
            {
              id: 'keep-going',
              label: decision.keepGoingLabel,
              hint: 'Works through the plan without asking',
              disabled: Boolean(blockedBy) || decision.keepGoingTurnsProblem !== null,
              // The turns this answer starts its goal with, under it.
              after: <KeepGoingTurns decision={decision} />,
              run: () => answer(true),
            },
          ]}
        />
      )}
    </>
  )
}
