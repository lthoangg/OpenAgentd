/**
 * Plan comments waiting in the chat composer, for the Plan tab: while some
 * wait there, Approve asks for them to be sent or removed first, as it does
 * for comments still in the tab. The composer reports its chip here.
 *
 * It also holds the plan review the user chose to answer in the chat box
 * from the Plan tab (Reply in chat with no comments): the composer gives
 * the box back for that review, as its own card's Reply in chat does.
 */
import { create } from 'zustand'
import type { PlanCommentsBlock } from './plan-comments-block'

interface PlanCommentsInChat {
  block: PlanCommentsBlock | null
  /** The plan review answered in the chat box (its question id). */
  repliedReview: string | null
}

/** Approve's hint while comments wait to be sent, in the Plan tab or the chat composer. */
export const UNSENT_COMMENTS_HINT = 'Send or remove your plan comments first'

export const usePlanCommentsInChat = create<PlanCommentsInChat>(() => ({ block: null, repliedReview: null }))

export function setPlanCommentsInChat(block: PlanCommentsBlock | null): void {
  if (usePlanCommentsInChat.getState().block !== block) usePlanCommentsInChat.setState({ block })
}

/** The user answers the plan review ``reviewId`` in the chat box: the composer shows the box for it. */
export function replyToPlanInChat(reviewId: string): void {
  if (usePlanCommentsInChat.getState().repliedReview !== reviewId) usePlanCommentsInChat.setState({ repliedReview: reviewId })
}
