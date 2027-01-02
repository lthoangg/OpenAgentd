/**
 * The chat's side of the Preview tab: a new page from the palette, a page
 * the agent opened (the ``preview`` tool card's Open button, by event), and
 * design feedback moving between a Preview
 * tab's comments and the composer.
 */
import { useCallback, useEffect, type RefObject } from 'react'
import { previewsAvailable, type PreviewTarget } from '@/api/preview'
import type { DesignFeedback } from '@/lib/design-feedback'
import { useReturnedFeedbackStore } from '@/stores/useReturnedFeedbackStore'
import type { InputComposerHandle } from '../InputComposer'
import { returnFileComments } from '../PlanReview/file-comments'
import { previewTargetForFeedback } from '../Preview/preview-comments'
import { OPEN_PREVIEW_EVENT, isPreviewTarget } from '../Preview/preview-events'

export function useChatPreview({ workspace, isMobile, inputRef, setWorkspacePanel, handleOpenPreview }: {
  workspace: string | null
  isMobile: boolean
  inputRef: RefObject<InputComposerHandle | null>
  setWorkspacePanel: (panel: null) => void
  handleOpenPreview: (target: PreviewTarget, options?: { focusOnly?: boolean }) => void
}) {
  const handleOpenNewPreview = useCallback(() => {
    if (!workspace) return
    void import('../Preview/preview-mentions').then(({ newPreviewTarget }) => handleOpenPreview(newPreviewTarget(workspace)))
  }, [handleOpenPreview, workspace])

  const handleSendPreviewComments = useCallback((feedback: DesignFeedback) => {
    inputRef.current?.addDesignFeedback(feedback)
    // A phone shows the Review panel over the chat: go back to the message
    // box, where the comments now are.
    if (isMobile) setWorkspacePanel(null)
    inputRef.current?.focus()
  }, [inputRef, isMobile, setWorkspacePanel])

  // The Preview console's errors, as a paragraph of the draft (not sent).
  const handleSendPreviewText = useCallback((text: string) => {
    inputRef.current?.appendValue(text, { paragraph: true })
    if (isMobile) setWorkspacePanel(null)
    inputRef.current?.focus()
  }, [inputRef, isMobile, setWorkspacePanel])

  // The chip's x sends its comments back to the page or file they are on,
  // opening its tab on desktop (a page picks them up whenever it next mounts).
  const handleDesignFeedbackRemoved = useCallback((feedback: DesignFeedback) => {
    if (!workspace) return
    const onWords = returnFileComments(workspace, feedback)
    if (!onWords) useReturnedFeedbackStore.getState().give({ workspace, feedback })
    const target = previewTargetForFeedback(feedback)
    if (target && !isMobile && (onWords || previewsAvailable())) handleOpenPreview(target, { focusOnly: true })
  }, [handleOpenPreview, isMobile, workspace])

  // The `preview` tool card's Open button.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const target = (event as CustomEvent<unknown>).detail
      if (isPreviewTarget(target)) handleOpenPreview(target)
    }
    window.addEventListener(OPEN_PREVIEW_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_PREVIEW_EVENT, onOpen)
  }, [handleOpenPreview])

  return { handleOpenNewPreview, handleSendPreviewComments, handleSendPreviewText, handleDesignFeedbackRemoved }
}
