/**
 * The composer's imperative handle: what a parent may do to the draft (focus
 * it, set or append text, add chips and files, put back a failed send).
 * Lives beside InputComposer, which owns the state it changes.
 */
import { useImperativeHandle, type Dispatch, type ForwardedRef, type RefObject, type SetStateAction } from 'react'
import { focusQuietly } from '@/lib/focus/quiet'
import type { DesignFeedback } from '@/lib/design-feedback'
import type { PastedText } from '@/lib/composer/pasted-text'
import { mergePlanComments, type PlanCommentsBlock } from '../PlanReview/plan-comments-block'
import { splitMessageBlocks } from './blocks'
import type { InputComposerHandle } from './index'

/** The last submitted draft, held only until the send is confirmed or restored. */
export interface ComposerSubmission {
  value: string
  files: File[]
  mentions: string[]
  pastedTexts: PastedText[]
  designFeedback: DesignFeedback[]
  planComments: PlanCommentsBlock | null
}

interface ComposerHandleDeps {
  textareaRef: RefObject<HTMLTextAreaElement | null>
  value: string
  files: File[]
  pastedTexts: PastedText[]
  designFeedback: DesignFeedback[]
  planComments: PlanCommentsBlock | null
  lastSubmissionRef: RefObject<ComposerSubmission | null>
  setValue: Dispatch<SetStateAction<string>>
  setFiles: (files: File[]) => void
  addAllowedFiles: (files: File[]) => void
  setMentions: Dispatch<SetStateAction<string[]>>
  setPastedTexts: Dispatch<SetStateAction<PastedText[]>>
  setDesignFeedback: Dispatch<SetStateAction<DesignFeedback[]>>
  setPlanComments: Dispatch<SetStateAction<PlanCommentsBlock | null>>
  resetDraftState: () => void
  placeCaret: (at: number) => void
  resizeAfterLayout: (after?: () => void) => void
  abandonDictation: () => void
}

export function useComposerHandle(ref: ForwardedRef<InputComposerHandle>, {
  textareaRef, value, files, pastedTexts, designFeedback, planComments, lastSubmissionRef,
  setValue, setFiles, addAllowedFiles, setMentions, setPastedTexts, setDesignFeedback, setPlanComments,
  resetDraftState, placeCaret, resizeAfterLayout, abandonDictation,
}: ComposerHandleDeps) {
  const isEmpty = () =>
    value.trim().length === 0 && files.length === 0 && pastedTexts.length === 0 && designFeedback.length === 0 && !planComments
  useImperativeHandle(ref, () => ({
    isEmpty,
    focus: (options) => {
      const el = textareaRef.current
      if (!el) return
      // Handing focus back (page load, panel close) isn't keyboard-steered,
      // but a script focus() on a fresh page counts as :focus-visible. Focus
      // quietly then: Tab still continues from here.
      if (options?.expand === false) focusQuietly(el, {})
      // No scroll: the docked composer is on screen, and iOS scrolling the
      // page to it as the keyboard rises shoved the whole shell up.
      else el.focus({ preventScroll: true })
    },
    setValue: (text, options) => {
      // Another draft: speech meant for this one must not run on into it.
      abandonDictation()
      // A restored message's blocks come back as chips.
      const split = splitMessageBlocks(text)
      setValue(split.text)
      setMentions([...(options?.mentions ?? [])])
      setPastedTexts(split.pastedTexts)
      setDesignFeedback(split.designFeedback)
      setPlanComments(split.planComments)
      resetDraftState()
      // Recalculate height after injecting text programmatically — see
      // ``resizeAfterLayout`` for why this must wait two frames.
      resizeAfterLayout()
    },
    appendValue: (text: string, options?: { paragraph?: boolean; mentions?: readonly string[] }) => {
      const split = splitMessageBlocks(text)
      if (split.pastedTexts.length > 0) setPastedTexts((prev) => [...prev, ...split.pastedTexts])
      if (split.designFeedback.length > 0) setDesignFeedback((prev) => [...prev, ...split.designFeedback])
      const addedPlan = split.planComments
      if (addedPlan) setPlanComments((prev) => mergePlanComments(prev, addedPlan))
      const added = split.text
      if (added) {
        setValue((prev) => {
          if (options?.paragraph) return prev.trim() ? `${prev.trimEnd()}\n\n${added}` : added
          const spacer = prev && !/\s$/.test(prev) ? ' ' : ''
          return `${prev}${spacer}${added}`
        })
      }
      const addedMentions = options?.mentions
      if (addedMentions && addedMentions.length > 0) {
        // Tokens not present in the text are pruned by the sync effect.
        setMentions((prev) => {
          const next = [...prev, ...addedMentions.filter((path) => path && !prev.includes(path))]
          return next.length !== prev.length ? next : prev
        })
      }
      resetDraftState()
      resizeAfterLayout()
    },
    addDesignFeedback: (feedback: DesignFeedback) => {
      if (feedback.items.length === 0) return
      setDesignFeedback((prev) => [...prev, feedback])
      resetDraftState()
      resizeAfterLayout()
    },
    addPlanComments: (block: PlanCommentsBlock) => {
      if (block.comments.length === 0) return
      setPlanComments((prev) => mergePlanComments(prev, block))
      resetDraftState()
      resizeAfterLayout()
    },
    insertText: (text: string) => {
      const el = textareaRef.current
      setValue((prev) => {
        const start = el?.selectionStart ?? prev.length
        const end = el?.selectionEnd ?? start
        const next = prev.slice(0, start) + text + prev.slice(end)
        // Single rAF (not ``resizeAfterLayout``): this path forwards live
        // keystrokes, so the caret must land as soon as React has painted.
        requestAnimationFrame(() => placeCaret(start + text.length))
        return next
      })
      resetDraftState()
    },
    setFiles: (nextFiles: File[]) => {
      setFiles(nextFiles)
    },
    addFiles: (nextFiles: File[]) => {
      addAllowedFiles(nextFiles)
    },
    restoreLastSubmission: () => {
      const snapshot = lastSubmissionRef.current
      if (!snapshot) return
      // One restore per submission — a second failure report (or a retry
      // that also failed) must not resurrect an older draft.
      lastSubmissionRef.current = null
      // The failure can land seconds later, by which time the user may have
      // moved on and started typing. Their current draft wins; overwriting it
      // would trade one lost message for another.
      if (!isEmpty()) return

      setValue(snapshot.value)
      setFiles(snapshot.files)
      setMentions(snapshot.mentions)
      setPastedTexts(snapshot.pastedTexts)
      setDesignFeedback(snapshot.designFeedback)
      setPlanComments(snapshot.planComments)
      resetDraftState()
      resizeAfterLayout(() => textareaRef.current?.focus())
    },
  }))
}
