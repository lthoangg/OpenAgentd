/**
 * The chat's side of the Plan tab's comments: **Reply in chat** moves them
 * into the composer as one chip (a phone closes the Review panel to show
 * it), a phone's **Send** posts them as the next message and keeps the plan
 * on screen, and the chip's x hands them back to the open review's draft. The
 * composer reports its chip so the Plan tab knows comments wait there.
 */
import { useCallback, type RefObject } from 'react'
import { useAgentStore } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import type { InputComposerHandle } from '../InputComposer'
import { readPlanReviewDraft, writePlanReviewDraft } from '../PlanReview/plan-comments'
import { composeWithPlanComments, type PlanCommentsBlock, type PlanCommentsHandoff } from '../PlanReview/plan-comments-block'
import { replyToPlanInChat, setPlanCommentsInChat } from '../PlanReview/plan-comments-in-chat'
import { sendFromComposer } from './heldMessages'

export function useChatPlanComments({ workspace, isMobile, inputRef, setWorkspacePanel }: {
  workspace: string | null
  isMobile: boolean
  inputRef: RefObject<InputComposerHandle | null>
  setWorkspacePanel: (panel: null) => void
}) {
  const handleSendPlanComments = useCallback(({ block, text }: PlanCommentsHandoff) => {
    // The box comes back for this review even with nothing to move: the
    // composer's card stood in its place, so there was nowhere to type.
    const review = openQuestion(useAgentStore.getState())
    if (review?.kind === 'plan_review') replyToPlanInChat(review.id)
    if (block) {
      inputRef.current?.addPlanComments(block)
      // Said now, not after the box reports its chip: the plan in the box's
      // place gives the box back at once (``useNeedReply``), so focus lands.
      setPlanCommentsInChat(block)
    }
    if (text?.trim()) inputRef.current?.appendValue(text.trim(), { paragraph: true })
    // A phone shows the Review panel over the chat: go back to the message
    // box, where the comments now are.
    if (isMobile) setWorkspacePanel(null)
    // After the render that shows the box (a hidden box takes no focus).
    setTimeout(() => inputRef.current?.focus(), 0)
  }, [inputRef, isMobile, setWorkspacePanel])

  // The chip's x: the comments go back to the plan they were made on, while
  // its review is still open. A closed review has nothing to take them.
  const handlePlanCommentsRemoved = useCallback((block: PlanCommentsBlock) => {
    const store = useAgentStore.getState()
    const question = openQuestion(store)
    const sessionId = store.sessionId
    if (!question || question.kind !== 'plan_review' || question.sessionId !== sessionId) return
    const draft = readPlanReviewDraft(question.id)
    const stamp = Date.now().toString(36)
    const returned = block.comments.map((comment, index) => ({ id: `returned-${stamp}-${index}`, quote: comment.quote, text: comment.text }))
    writePlanReviewDraft(question.id, { ...draft, comments: [...draft.comments, ...returned] })
  }, [])

  // Send from the plan: the same message Reply in chat would send, without
  // the trip to the composer. The plan review takes no steering prompt
  // (``steeringReplacesQuestion``): a reply is how a review asks for changes.
  const handlePostPlanComments = useCallback(async (block: PlanCommentsBlock) => {
    if (!workspace) return false
    return sendFromComposer(workspace, composeWithPlanComments('', block))
  }, [workspace])

  return { handleSendPlanComments, handlePostPlanComments, handlePlanCommentsRemoved, handlePlanCommentsChange: setPlanCommentsInChat }
}
