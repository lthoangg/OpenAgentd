/**
 * A phone's Send in the Plan tab (redesign 6.5): the review's comments go
 * out as the next message from the plan, which stays on screen. The draft
 * empties only once the message went; a failure leaves the comments where
 * they are and says so. The outcome belongs to the review it was sent on.
 */
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { REVIEW_DECK_BUTTON_CLASS } from './ReviewPill'
import type { PlanCommentsBlock } from './plan-comments-block'

/** How the last Send ended: none yet, it went, or it did not. */
export type PostOutcome = 'none' | 'sent' | 'failed'

export function usePlanCommentsPost(reviewId: string | null, onPost: ((block: PlanCommentsBlock) => Promise<boolean>) | undefined) {
  // A new review starts with nothing sent from it.
  const [post, setPost] = useState<{ outcome: PostOutcome; review: string | null }>({ outcome: 'none', review: reviewId })
  if (reviewId && post.review !== reviewId) setPost({ outcome: 'none', review: reviewId })
  // A second tap while the message goes out sends nothing more.
  const posting = useRef(false)

  const send = async (block: PlanCommentsBlock, onSent: () => void) => {
    if (!onPost || posting.current || block.comments.length === 0) return
    const from = reviewId
    posting.current = true
    const sent = await onPost(block).catch(() => false)
    posting.current = false
    if (sent) onSent()
    setPost({ outcome: sent ? 'sent' : 'failed', review: from })
  }
  // A new comment starts a new send: the last one's line goes.
  const reset = () => {
    if (post.outcome !== 'none') setPost({ outcome: 'none', review: reviewId })
  }
  return { outcome: post.outcome, send, reset }
}

/** Under the plan once the comments went: where the answer will show. */
export function PlanCommentsSentLine() {
  return (
    <p role="status" className="shrink-0 border-t border-(--color-border-subtle) px-4 py-2 text-meta text-(--color-text-muted) motion-safe:animate-in motion-safe:fade-in-0 animation-duration-(--motion-fast)">
      Sent. The agent answers in the chat and revises the plan here.
    </p>
  )
}

/** Send, under the comment list, and why the last one did not go. */
export function PlanCommentsSendRow({ count, disabled, failed, onSend }: { count: number; disabled: boolean; failed: boolean; onSend: () => void }) {
  return (
    <>
      <div className="flex items-center justify-end">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className={REVIEW_DECK_BUTTON_CLASS}
          aria-label={`Send ${count} ${count === 1 ? 'comment' : 'comments'} to the agent`}
          disabled={disabled}
          onClick={onSend}
        >
          Send
        </Button>
      </div>
      {failed && <p role="alert" className="text-meta text-(--color-error)">Couldn&apos;t send your comments. They are still here.</p>}
    </>
  )
}
