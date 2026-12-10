/**
 * The chat's side of the Plan tab's comments: **Reply in chat** moves them
 * into the composer as one chip (a phone closes the Review panel to show
 * it), a phone's **Send** posts them as the next message and keeps the plan
 * on screen, and the chip's x hands them back to the plan's draft. The
 * composer reports its chip so the Plan tab knows comments wait there.
 */
import { useCallback, type RefObject } from 'react'
import { useAgentStore } from '@/stores/useAgentStore'
import type { InputComposerHandle } from '../InputComposer'
import { readPlanReviewDraft, writePlanReviewDraft } from '../PlanReview/plan-comments'
import { composeWithPlanComments, type PlanCommentsBlock, type PlanCommentsHandoff } from '../PlanReview/plan-comments-block'
import { setPlanCommentsInChat } from '../PlanReview/plan-comments-in-chat'
import { planDraftId } from '../PlanReview/plan-review-state'
import { sendFromComposer } from './heldMessages'

export function useChatPlanComments({ workspace, isMobile, inputRef, setWorkspacePanel }: {
  workspace: string | null
  isMobile: boolean
  inputRef: RefObject<InputComposerHandle | null>
  setWorkspacePanel: (panel: null) => void
}) {
  const handleSendPlanComments = useCallback(({ block, text }: PlanCommentsHandoff) => {
    if (block) {
      inputRef.current?.addPlanComments(block)
      // Said now, not after the box reports its chip, so the Plan tab's
      // Approve waits for them at once.
      setPlanCommentsInChat(block)
    }
    if (text?.trim()) inputRef.current?.appendValue(text.trim(), { paragraph: true })
    // A phone shows the Review panel over the chat: go back to the message
    // box, where the comments now are.
    if (isMobile) setWorkspacePanel(null)
    // After the render that shows the box (a hidden box takes no focus).
    setTimeout(() => inputRef.current?.focus(), 0)
  }, [inputRef, isMobile, setWorkspacePanel])

  // The chip's x: the comments go back to the plan's draft (one per
  // session, ``planReviewTarget``), where the Plan tab shows them again.
  const handlePlanCommentsRemoved = useCallback((block: PlanCommentsBlock) => {
    const sessionId = useAgentStore.getState().sessionId
    if (!sessionId) return
    const id = planDraftId(sessionId)
    const draft = readPlanReviewDraft(id)
    const stamp = Date.now().toString(36)
    const returned = block.comments.map((comment, index) => ({ id: `returned-${stamp}-${index}`, quote: comment.quote, text: comment.text }))
    writePlanReviewDraft(id, { ...draft, comments: [...draft.comments, ...returned] })
  }, [])

  // Send from the plan: the same message Reply in chat would send, without
  // the trip to the composer: a reply is how the user asks for changes.
  const handlePostPlanComments = useCallback(async (block: PlanCommentsBlock) => {
    if (!workspace) return false
    return sendFromComposer(workspace, composeWithPlanComments('', block))
  }, [workspace])

  return { handleSendPlanComments, handlePostPlanComments, handlePlanCommentsRemoved, handlePlanCommentsChange: setPlanCommentsInChat }
}
