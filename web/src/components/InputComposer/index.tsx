// Not compiled: the React Compiler bails out of this file on its own —
// "reportedValueRef cannot be modified" — with or without the directive.
'use no memo'
import { useId, useRef, useState, useCallback, forwardRef, useEffect, type ReactNode } from 'react'
import { Paperclip, X } from 'lucide-react'
import { FilePreviewStrip } from '../FilePreviewStrip'
import { Collapsible } from '@/components/ui/collapsible'
import { lazySurface } from '@/lib/lazy-surface'
import type { PlanCommentsBlock } from '../PlanReview/plan-comments-block'
import { composeMessageBlocks } from './blocks'
import { findActiveMention, type FileRef } from './mentions'
import { useCommittedMentions } from './committedMentions'
import { COMPOSER_TEXT_CLASS, MentionOverlay } from './overlay'
import { findActiveSnippet } from './helpers'
import { InputComposerSuggestions } from './suggestions'
import { useInputComposerSuggestionEngine } from './suggestionEngine'
import { composerMaxHeight, useComposerScrollThumb, useTextareaAutosize } from './autosize'
import type { SlashCommand, SnippetCommand } from './commands'
import type { AgentCapabilities } from '@/api/types'
import { buildAcceptString } from './files'
import { useInputComposerAttachments } from './attachments'
import { useKeepKeyboard } from './keepKeyboard'
import { cn } from '@/lib/utils'
import { designFeedbackMentions, type DesignFeedback } from '@/lib/design-feedback'
import { usePromptHistory } from './history'
import { useIsMobile } from '@/hooks/use-mobile'
import { useIsPhone } from '@/hooks/use-is-phone'
import { deliveryForKey, type SendDelivery } from './deliveries'
import { SendButton } from './sendButton'
import type { ComposerActions } from '../composer/PlusMenu'
import { useComposerActions } from './plusActions'
import { usePastedTexts } from './pastedText'
import { useNewLines } from './newLines'
import { useComposerHandle, type ComposerSubmission } from './handle'
import { useStopKey } from './useStopKey'
import { useDictation } from './useDictation'
import { VoiceButton } from '../voice/VoiceButton'
import { isDictating } from '@/lib/voice/dictation-state'
import type { StopKind } from '@/stores/useAgentStore/run-state'
import { isImeComposing } from '@/lib/keyboard/chord'

// Loaded when first needed: most sessions show none of them.
const PastedTextStrip = lazySurface(() => import('../composer/PastedTextViews'), 'PastedTextStrip')
const DesignFeedbackStrip = lazySurface(() => import('../DesignFeedbackViews'), 'DesignFeedbackStrip')
const PlanCommentsChip = lazySurface(() => import('../PlanReview/PlanCommentsViews'), 'PlanCommentsChip')

// Literal class names, so Tailwind sees each one.
const MIN_LINES_CLASS = { 1: '', 2: 'min-h-[2lh]', 3: 'min-h-[3lh]', 4: 'min-h-[4lh]' } as const

// Re-export the public type so callers can import ``FileRef`` from this module
// alongside the component. (The helper ``findActiveMention`` is imported from
// './mentions' directly to keep this file free of non-component
// runtime exports — react-refresh requirement.)
export type { FileRef } from './mentions'

export interface InputComposerProps {
  /**
   * Resolves (or answers) ``true`` when a blocked send's text was handled —
   * a command or a form — so the box clears for it, as a send that goes out
   * does. Anything else leaves the draft whole.
   */
  onSubmit: (message: string, files?: File[], mentionedFiles?: string[], delivery?: SendDelivery) => void | boolean | Promise<void | boolean>
  onStop?: () => void
  onSlashCommand?: (id: string) => void
  onSnippetCommand?: (id: string) => Promise<string | null> | string | null
  slashCommands?: SlashCommand[]
  snippetCommands?: SnippetCommand[]
  /**
   * Workspace files/folders the user can reference with `@`. When the list is
   * empty (or omitted) the picker stays dormant — the `@` character behaves as
   * plain text.
   */
  fileRefs?: FileRef[]
  onFileRefsNeeded?: () => void
  isStreaming?: boolean
  /** Where a Stop stands (``stopPhase`` in ``run-state``): the Stop button shows it. */
  stopPhase?: StopKind
  disabled?: boolean
  /**
   * Why a message cannot go out now (the server does not answer). Send is
   * disabled with this as its description and Enter sends nothing, but the
   * box stays editable and keeps the draft.
   */
  sendBlockedReason?: string | null
  placeholder?: string
  autoFocus?: boolean
  capabilities?: AgentCapabilities
  /**
   * When true, the component renders only the inner rounded pill (no
   * top border, no background row chrome). The parent (``Composer``)
   * provides the placement around it.
   */
  floating?: boolean
  /**
   * When true, file previews render below the input container instead of
   * above it: the new-session screen's centered composer.
   */
  filesBelow?: boolean
  suggestionsBelow?: boolean
  /** How many lines tall the empty box opens: four for the desktop new chat, more than one on a phone. */
  minLines?: 1 | 2 | 3 | 4
  /**
   * The run deck's "+" control, given what it may do to the draft. Without
   * it the row shows a plain Attach button.
   */
  renderPlus?: (actions: ComposerActions) => ReactNode
  /** Run deck controls after the mode toggle (the run chip, the MCP chip). */
  deck?: ReactNode
  /** Run deck controls just before Send (the context ring). */
  deckEnd?: ReactNode
  /** Forwarded to the textarea. */
  onFocus?: () => void
  /**
   * Fired when the textarea blurs. ``empty`` is ``false`` while the input
   * holds uncommitted content (text, attachments or design feedback).
   */
  onBlur?: (empty: boolean) => void
  /**
   * Called whenever uncommitted content (text or attachments) appears or
   * disappears.
   */
  onHasContentChange?: (hasContent: boolean) => void
  /** Called whenever the current unsent text, or the ``@path`` mentions in it, change. */
  onValueChange?: (value: string, mentions: readonly string[]) => void
  /** Called when the suggestions menu open state changes (slash, snippet, or mention). */
  onSuggestionsMenuChange?: (open: boolean) => void
  /** Newest-first prompt history supplied by the parent, e.g. loaded chat history. */
  historyPrompts?: string[]
  /**
   * ``↑``/``↓`` recalled a history prompt into the input (its text), or
   * walked back out to an empty draft (``null``).
   */
  onHistoryRecall?: (prompt: string | null) => void
  /** A design feedback chip's x was clicked; the chip is already gone. */
  onDesignFeedbackRemoved?: (feedback: DesignFeedback) => void
  /**
   * The plan comments chip left the draft without being sent (its x, or a
   * draft replaced): the comments go back to the plan.
   */
  onPlanCommentsRemoved?: (block: PlanCommentsBlock) => void
  /** The draft's plan comments changed (``null``: none). */
  onPlanCommentsChange?: (block: PlanCommentsBlock | null) => void
}

export interface InputComposerHandle {
  /**
   * ``expand: false`` hands focus back quietly (no focus ring): a page load
   * or a closing panel, not the user steering to the composer.
   */
  focus: (options?: { expand?: boolean }) => void
  /** Replace the text; ``mentions`` as in ``appendValue``. */
  setValue: (text: string, options?: { mentions?: readonly string[] }) => void
  /**
   * ``paragraph`` puts a blank line, rather than a space, before the text.
   * ``mentions`` registers ``@path`` tokens inside ``text`` as committed
   * mentions, so they render as chips and the backend attaches the files.
   */
  appendValue: (text: string, options?: { paragraph?: boolean; mentions?: readonly string[] }) => void
  /** Attach design feedback from a Preview tab as a removable chip. */
  addDesignFeedback: (feedback: DesignFeedback) => void
  /** Attach comments from the Plan tab; they merge into the one plan comments chip. */
  addPlanComments: (block: PlanCommentsBlock) => void
  insertText: (text: string) => void
  setFiles: (files: File[]) => void
  addFiles: (files: File[]) => void
  /**
   * Put back the text, attachments, and mode of the last submitted message.
   * Called when the send failed — the composer clears optimistically, so this
   * is what stops a failed request from destroying the user's work. No-ops if
   * the user has already started a new draft.
   */
  restoreLastSubmission: () => void
  /** Nothing unsent in the box: no text, files, or attached blocks. */
  isEmpty: () => boolean
}


export const InputComposer = forwardRef<InputComposerHandle, InputComposerProps>(function InputComposer({
  onSubmit,
  onStop,
  onSlashCommand,
  onSnippetCommand,
  slashCommands = [],
  snippetCommands = [],
  fileRefs = [],
  onFileRefsNeeded,
  isStreaming = false,
  stopPhase = 'none',
  disabled,
  sendBlockedReason = null,
  placeholder = 'Message OpenAgentd…',
  autoFocus,
  capabilities,
  floating = false,
  filesBelow = false,
  suggestionsBelow,
  minLines = 1,
  renderPlus,
  deck,
  deckEnd,
  onFocus,
  onBlur,
  onHasContentChange,
  onValueChange,
  onSuggestionsMenuChange,
  historyPrompts = [],
  onHistoryRecall,
  onDesignFeedbackRemoved,
  onPlanCommentsRemoved,
  onPlanCommentsChange,
}, ref) {
  const [value, setValue] = useState('')
  const {
    files,
    setFiles,
    fileInputRef,
    blobUrls,
    removeFile,
    addFiles: addAllowedFiles,
    handleDragEnter,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    handleFileSelect,
    handlePaste,
  } = useInputComposerAttachments({ capabilities })
  // Design feedback chips. Written into the message on send; text set from
  // outside (restores, history) has its blocks turned back into chips.
  const [designFeedback, setDesignFeedback] = useState<DesignFeedback[]>([])
  // The Plan tab's comments: one chip, written after the design feedback.
  const [planComments, setPlanComments] = useState<PlanCommentsBlock | null>(null)
  const [isComposing, setIsComposing] = useState(false)
  // The blocked reason's id, so the box can point a screen reader at it.
  const blockedReasonId = useId()

  /** Last submitted draft, held only until the send is confirmed or restored. */
  const lastSubmissionRef = useRef<ComposerSubmission | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isMobile = useIsMobile()

  // Height-to-content resizing. See autosize.ts.
  const {
    placeCaret,
    scheduleResize,
    resizeAfterLayout,
    resetHeightNow,
  } = useTextareaAutosize(textareaRef)
  // Long pastes as chips (pastedText.ts).
  const {
    pastedTexts, setPastedTexts, pasteAsChip, forgetLastPaste, undoPasteAsChip,
    changePastedText, removePastedText, putBackPastedText,
  } = usePastedTexts({ textareaRef, setValue, resizeAfterLayout, placeCaret })
  // Lists continue and open code blocks take Enter as a new line (newLines.ts).
  const { handleEnter } = useNewLines({ textareaRef, setValue, placeCaret, isMobile })
  // Desktop only: a phone's box keeps its own scroll indicator.
  const scrollThumb = useComposerScrollThumb(textareaRef, !isMobile, value)

  // Committed ``@mention`` tokens, selected and deleted whole (committedMentions.ts).
  const { mentions, setMentions, selectWholeMention, handleAtomicMentionDeletion } = useCommittedMentions({
    value,
    setValue,
    textareaRef,
    placeCaret,
  })

  const {
    mentionRange,
    setMentionRange,
    setSnippetRange,
    menu,
    activeIndex,
    setMenuIndex,
    optionRefs,
    commit,
    handleMenuKeyDown,
  } = useInputComposerSuggestionEngine({
    value,
    setValue,
    textareaRef,
    placeCaret,
    slashCommands,
    snippetCommands,
    fileRefs,
    onSnippetCommand,
    onSlashCommand,
    setMentions,
    onSuggestionsMenuChange,
  })

  // ↑/↓ recall of sent prompts (history.ts).
  const { setHistoryIndex, handleHistoryKeyDown, rememberPrompt } = usePromptHistory({
    historyPrompts,
    value,
    hasPastedTexts: pastedTexts.length > 0,
    designFeedback,
    hasPlanComments: planComments !== null,
    setValue,
    setPastedTexts,
    setDesignFeedback,
    setPlanComments,
    setMentionRange,
    setSnippetRange,
    placeCaret,
    onHistoryRecall,
  })

  // Refresh the active mention window from the current caret position. Called
  // whenever the caret might have moved without the value changing (arrow keys,
  // click, focus from history nav). Cheap; just a left-scan from the caret.
  const syncMention = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    const caret = el.selectionStart ?? el.value.length
    const selectionEnd = el.selectionEnd ?? caret

    // Atomic mention selection: a caret inside a committed mention selects it whole.
    if (caret === selectionEnd && selectWholeMention(el, caret)) return

    const next = findActiveMention(el.value, caret)
    setSnippetRange(next !== null ? null : findActiveSnippet(el.value, caret))
    setMentionRange((prev) => {
      if (!prev && !next) return prev
      if (
        prev && next &&
        prev.start === next.start &&
        prev.end === next.end &&
        prev.query === next.query
      ) return prev
      return next
    })
  }, [selectWholeMention, setMentionRange, setSnippetRange])

  // Shared bookkeeping for every programmatic draft mutation: leave history
  // navigation and close any open picker — a value replacement invalidates
  // the pickers' ``start``/``end`` indices, which refer to the old text.
  const resetDraftState = useCallback(() => {
    setHistoryIndex(-1)
    setMentionRange(null)
    setSnippetRange(null)
  }, [setHistoryIndex, setMentionRange, setSnippetRange])

  // What a send leaves behind: the prompt joins the history and the box
  // clears. A send that goes out always ends here; a blocked send ends here
  // only when its text was a command or form the parent handled.
  const clearAfterSubmit = useCallback((message: string) => {
    rememberPrompt(message)
    setValue('')
    setFiles([])
    setMentions([])
    setPastedTexts([])
    setDesignFeedback([])
    setPlanComments(null)
    resetDraftState()
    setMenuIndex(0)
    // Reset the visible height synchronously — see ``resetHeightNow`` for
    // why this can't wait for the next animation frame.
    resetHeightNow()
  }, [rememberPrompt, resetDraftState, resetHeightNow, setMenuIndex, setValue, setFiles, setMentions, setPastedTexts, setDesignFeedback, setPlanComments])

  // Speech into the draft (useDictation.ts). ``submit`` comes later: it reads the dictation.
  const submitRef = useRef<(delivery?: SendDelivery) => void>(() => {})
  const dictation = useDictation({
    value, setValue, textareaRef, placeCaret, scheduleResize, disabled: disabled ?? false,
    send: (delivery) => submitRef.current(delivery),
  })

  // What the parent may do to the draft (handle.ts).
  useComposerHandle(ref, {
    textareaRef, value, files, pastedTexts, designFeedback, planComments, lastSubmissionRef,
    setValue, setFiles, addAllowedFiles, setMentions, setPastedTexts, setDesignFeedback, setPlanComments,
    resetDraftState, placeCaret, resizeAfterLayout, abandonDictation: dictation.abandon,
  })

  const setTextareaRef = useCallback((node: HTMLTextAreaElement | null) => {
    textareaRef.current = node
  }, [])

  const submit = useCallback((delivery: SendDelivery = 'steer') => {
    if (disabled) return
    // Send ends the speech; the message goes out once its last words are in.
    if (isDictating(dictation.state)) {
      dictation.stop(delivery)
      return
    }
    const trimmed = value.trim()
    const hasFeedback = pastedTexts.length > 0 || designFeedback.length > 0 || planComments !== null
    if (trimmed.length === 0 && files.length === 0 && !hasFeedback) return
    if (isStreaming && trimmed.length === 0 && !hasFeedback) return

    // A blocked send never clears or sends the box. A draft that starts with
    // "/" still reaches the parent: a slash command in it (``/model``,
    // ``/btw …``) runs without a send, and the parent drops a plain message
    // that is not one — the draft stays either way.
    if (sendBlockedReason) {
      if (!trimmed.startsWith('/')) return
      const blockedMessage = composeMessageBlocks(trimmed, designFeedback, planComments, pastedTexts)
      const blockedMentions = [...new Set([...mentions, ...designFeedback.flatMap(designFeedbackMentions)])]
      void Promise.resolve(onSubmit(
        blockedMessage,
        files.length > 0 ? files : undefined,
        blockedMentions.length > 0 ? blockedMentions : undefined,
        delivery,
      )).then((handled) => {
        if (handled) clearAfterSubmit(blockedMessage)
      })
      return
    }

    // Snapshot everything the clear below is about to throw away, so a
    // failed send can hand it back (see ``restoreLastSubmission``).
    lastSubmissionRef.current = { value: trimmed, files, mentions, pastedTexts, designFeedback, planComments }

    // Pastes, design feedback and plan comments are written after the typed
    // text (so slash commands still lead), and design sources become mentions.
    const message = composeMessageBlocks(trimmed, designFeedback, planComments, pastedTexts)
    const allMentions = [...new Set([...mentions, ...designFeedback.flatMap(designFeedbackMentions)])]

    // Say the box is empty before the owner sees the message: the first
    // message of a new chat moves the chat's draft to the session it
    // creates, and the clear reported afterwards (or never, when the chat's
    // composer remounts) left the sent text there as an unsent draft.
    reportedValueRef.current = ''
    onValueChange?.('', [])
    onSubmit(
      message,
      files.length > 0 ? files : undefined,
      allMentions.length > 0 ? allMentions : undefined,
      delivery,
    )
    clearAfterSubmit(message)
  }, [disabled, sendBlockedReason, value, files, isStreaming, onSubmit, mentions, pastedTexts, designFeedback, planComments, onValueChange, clearAfterSubmit, dictation])
  submitRef.current = submit

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(e.nativeEvent)) return
    if (undoPasteAsChip(e)) return
    if (dictation.undo(e)) return

    // Word-by-word caret movement (Alt/Ctrl+Arrow) is native textarea
    // behaviour; `onSelect` keeps the mention picker in sync afterwards.
    if (handleAtomicMentionDeletion(e)) return
    if (handleMenuKeyDown(e)) return
    if (handleHistoryKeyDown(e)) return

    if (handleEnter(e) === 'handled') return
    if (e.key === 'Enter' && !e.shiftKey && !isMobile) {
      // A held key repeats keydowns, and one hold sends once: the repeats
      // after a need frame closed under a held key must not send the draft
      // the composer just got back. On a phone Enter never sends, so a held
      // Return keeps adding lines there and this guard stays out of its way.
      if (e.repeat) e.preventDefault()
      else {
        e.preventDefault()
        submit(isStreaming ? deliveryForKey(e) : 'steer')
      }
    }
  }

  // esc esc stops the run (one esc cancels a dictation instead); typing disarms the first esc (useStopKey.ts).
  const escStop = useStopKey({ canStop: isStreaming && !disabled && stopPhase !== 'interrupting' && !isDictating(dictation.state), onStop, rootRef: textareaRef })

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value
    if (escStop.hint) escStop.cancel()
    forgetLastPaste()
    setValue(nextValue)
    setHistoryIndex(-1)
    setMenuIndex(0)
    // ``selectionStart`` is already at the post-change caret position by the
    // time React fires onChange.
    const caret = e.target.selectionStart ?? nextValue.length
    const next = findActiveMention(nextValue, caret)
    if (next) onFileRefsNeeded?.()
    setMentionRange(next)
    setSnippetRange(next !== null ? null : findActiveSnippet(nextValue, caret))
    scheduleResize()
  }

  const hasText = value.trim().length > 0
  // A paste, design feedback or plan comments alone are a sendable message.
  const hasMessage = hasText || pastedTexts.length > 0 || designFeedback.length > 0 || planComments !== null
  // Report changes only: the empty box a composer mounts with, or another
  // session's `onValueChange`, would write over the draft being opened.
  const reportedValueRef = useRef<string | null>(null)
  useEffect(() => {
    // Drafts include the blocks, so a restored draft brings the chips back.
    const blocks = pastedTexts.length > 0 || designFeedback.length > 0 || planComments
    const text = blocks ? composeMessageBlocks(value, designFeedback, planComments, pastedTexts) : value
    const next = mentions.length > 0 ? JSON.stringify([text, mentions]) : text
    const previous = reportedValueRef.current
    reportedValueRef.current = next
    if (previous === null || previous === next) return
    onValueChange?.(text, mentions)
  }, [onValueChange, value, mentions, pastedTexts, designFeedback, planComments])
  useEffect(() => {
    onPlanCommentsChange?.(planComments)
  }, [onPlanCommentsChange, planComments])


  // Surface "has uncommitted content" to the parent so a minimized bar
  // can re-expand when the user attaches a file via the slim strip.
  // Edge-triggered on the boolean — not on the underlying length values —
  // so we only re-render the parent when crossing 0↔1.
  const hasContent = hasMessage || files.length > 0
  const lastHasContentRef = useRef(hasContent)
  useEffect(() => {
    if (lastHasContentRef.current !== hasContent) {
      lastHasContentRef.current = hasContent
      onHasContentChange?.(hasContent)
    }
  }, [hasContent, onHasContentChange])

  // Single-row, horizontally scrollable list so many attachments don't push
  // the input off-screen vertically. The strip owns its own scroll-position
  // hint (matches pencil's MultiAttachOverflow `attachmentScrollHint`).
  // The strip folds open (ui/collapsible) as the first file lands, instead of
  // pushing the composer, and the transcript above it, up in one frame.
  const filePreviews = (
    <Collapsible open={files.length > 0}>
      {files.length > 0 && (
        <FilePreviewStrip
          files={files}
          blobUrls={blobUrls}
          onRemove={removeFile}
          filesBelow={filesBelow}
        />
      )}
    </Collapsible>
  )

  const pasteChips = pastedTexts.length > 0 ? (
    <PastedTextStrip
      items={pastedTexts}
      below={filesBelow}
      onChange={changePastedText}
      onRemove={removePastedText}
      onPutBack={putBackPastedText}
    />
  ) : null

  const feedbackChips = designFeedback.length > 0 ? (
    <DesignFeedbackStrip
      items={designFeedback}
      below={filesBelow}
      onRemove={(index) => {
        const removed = designFeedback[index]
        setDesignFeedback((prev) => prev.filter((_, i) => i !== index))
        if (removed) onDesignFeedbackRemoved?.(removed)
      }}
    />
  ) : null

  const removePlanComments = useCallback(() => {
    if (!planComments) return
    setPlanComments(null)
    onPlanCommentsRemoved?.(planComments)
  }, [onPlanCommentsRemoved, planComments])

  const planChip = planComments ? (
    <PlanCommentsChip block={planComments} below={filesBelow} onRemove={removePlanComments} />
  ) : null

  // Icon controls on the action row are borderless (DESIGN.md → Buttons):
  // ghost at rest, keycap fill on hover. The run deck's steps, as Send: 28px
  // on desktop, 32px in a narrow mouse window, 36px on touch (a phone too,
  // where the touch area grows to 44px).
  const actionBtnClass =
    'relative touch-hit flex size-8 shrink-0 items-center justify-center rounded-control text-(--color-text-muted) transition-[color,background-color,scale] duration-(--motion-instant) hover:bg-(--color-fill-hover) hover:text-(--color-text) active:bg-(--color-border-subtle) dark:active:bg-(--color-border) pointer-coarse:active:scale-90 motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-50 md:size-7 pointer-coarse:size-9'

  const stopClick = (e: React.MouseEvent) => e.stopPropagation()

  // Send, Stop and the mode toggle keep a phone's keyboard up (keepKeyboard.ts).
  const { keepKeyboard, refocusAfterTap } = useKeepKeyboard(textareaRef, isMobile)

  // What the "+" menu may do to the draft (plusActions.ts).
  const composerActions = useComposerActions({
    addAllowedFiles,
    fileInputRef,
    textareaRef,
    setValue,
    setHistoryIndex,
    setDesignFeedback,
    clearPastedTexts: () => setPastedTexts([]),
    clearPlanComments: removePlanComments,
    resetDraftState,
    setMentionRange,
    setSnippetRange,
    placeCaret,
    resizeAfterLayout,
    onFileRefsNeeded,
  })

  // A phone keeps Send one pill (sendButton.tsx) and the context ring with the run controls.
  const isPhone = useIsPhone()
  // A phone gives the microphone the run controls' room, and has no Escape:
  // the "+" is the way out, back to the draft as it was.
  const talking = isPhone && isDictating(dictation.state)
  const plusEl = talking ? (
    <button
      type="button"
      onClick={(e) => { stopClick(e); dictation.cancel() }}
      aria-label="Cancel and put the text back"
      className={cn(actionBtnClass, 'rounded-full bg-(--bg-key)')}
    >
      <X size={14} aria-hidden="true" />
    </button>
  ) : renderPlus ? renderPlus(composerActions) : (
    <button
      type="button"
      onClick={(e) => { stopClick(e); fileInputRef.current?.click() }}
      disabled={disabled}
      aria-label="Attach file"
      className={actionBtnClass}
    >
      <Paperclip size={14} aria-hidden="true" />
    </button>
  )

  const effectivePlaceholder = disabled
    ? 'Waiting for response…'
    : isStreaming
      ? 'Steer or queue a follow-up…'
      : placeholder

  const activePopupId = menu?.id
  const activeOptionId = menu && activeIndex >= 0 ? `${menu.id}-option-${activeIndex}` : undefined

  const messageSlot = (
    <div className="flex w-full items-center">
      {/* Position context for the chip overlay. ``relative`` + ``w-full``
          keep the overlay's bounding box equal to the textarea's, so
          chips line up pixel-for-pixel with the text glyphs above them. */}
      <div className="relative w-full">
      <MentionOverlay
        value={value}
        activeRange={mentionRange}
        textareaRef={textareaRef}
        fileRefs={fileRefs}
        mentions={mentions.length > 0 ? mentions : undefined}
        liveWords={dictation.words}
      />
      <textarea
        ref={setTextareaRef}
        value={value}
        onCompositionStart={() => setIsComposing(true)}
        onCompositionEnd={() => setIsComposing(false)}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        // Caret-only moves (arrow keys, Home/End) don't fire onChange but
        // they can land the caret inside an existing `@token`. ``onSelect``
        // is the React-supported event that fires on selection / caret
        // moves and works in jsdom (used by our tests), so it's the
        // right hook for keeping the picker in sync.
        onSelect={syncMention}
        onClick={syncMention}
        onPaste={(e) => { if (!pasteAsChip(e)) handlePaste(e) }}
        onFocus={(e) => {
          onFocus?.()
          if (findActiveMention(value, e.currentTarget.selectionStart ?? value.length)) onFileRefsNeeded?.()
        }}
        onBlur={() => {
          const empty = value.trim().length === 0 && files.length === 0 && pastedTexts.length === 0 && designFeedback.length === 0 && !planComments
          onBlur?.(empty)
          // Close all pickers on blur — clicks on their items use
          // ``onMouseDown`` with ``preventDefault`` so they fire before the
          // textarea blurs and the menu still gets to commit its choice.
          setMentionRange(null)
          setSnippetRange(null)
        }}
        disabled={disabled}
        placeholder={effectivePlaceholder}
        rows={1}
        autoFocus={autoFocus}
        // The blocked reason sits beside a Send button that cannot take
        // focus while disabled: the box points a screen reader at it.
        aria-describedby={sendBlockedReason ? blockedReasonId : undefined}
        // ``p-0`` zeroes WebKit's asymmetric default textarea padding (WKWebView
        // in the macOS Tauri shell ships ~2px top + ~1px bottom that bias the
        // single-line baseline upward). ``align-middle`` keeps the textarea's
        // bounding box centred in its row.
        //
        // ``text-transparent`` + ``caret-color`` hides the textarea's own
        // glyphs so the syntax-highlight overlay (``MentionOverlay``) is
        // the one painting visible text. The caret stays visible. The
        // placeholder is exempt from ``text-transparent`` — it's owned by
        // ``::placeholder`` and ``placeholder-(--color-text-muted)``
        // keeps it readable.
        // ``scrollbar-none`` hides the textarea's own scrollbar. Without it,
        // the textarea grows a ~15px-wide vertical scrollbar once content
        // exceeds ``maxHeight``, which narrows its inner text-width and makes
        // it wrap a few characters earlier than the overlay mirror (which
        // has no scrollbar), and the spellcheck squiggle drifts off its word.
        className={cn(
          'block w-full resize-none scrollbar-none overscroll-contain bg-transparent p-0 align-middle break-words caret-(--color-text) placeholder-(--color-text-muted) selection:bg-(--color-accent)/30 selection:text-(--color-text) outline-none focus:outline-none disabled:opacity-50',
          // Shared with the mirror, so the caret stays on the painted text.
          COMPOSER_TEXT_CLASS,
          isComposing ? 'text-(--color-text)' : 'text-transparent',
          MIN_LINES_CLASS[minLines],
        )}
        // Cap matches the ``resize()`` ceiling in autosize.ts so the
        // JS-driven height and the CSS limit stay in lockstep.
        style={{ maxHeight: composerMaxHeight() }}
        // Spellcheck disabled: the squiggle is painted by the browser under
        // the textarea's own glyphs, but the visible text comes from the
        // overlay mirror. Even with identical font/wrap/scroll the two
        // text-layout paths drift by 1–2px, leaving the squiggle a word
        // off. Same call Discord/Slack/ChatGPT make for the same reason.
        spellCheck={false}
        // Prompts carry code and paths: on desktop, no smart quotes, dashes
        // or autocapitalised identifiers. Phone keyboards keep theirs.
        autoCorrect={isMobile ? undefined : 'off'}
        autoCapitalize={isMobile ? undefined : 'off'}
        aria-label="Message input"
        // F6 lands here when it enters the composer (lib/focus-regions).
        data-region-entry=""
        aria-expanded={menu !== null}
        aria-controls={activePopupId}
        aria-activedescendant={activeOptionId}
      />
      {scrollThumb && (
        // The box's hidden scrollbar, drawn just past the text's right edge
        // so it never narrows the text (``useComposerScrollThumb``).
        <span
          aria-hidden="true"
          data-composer-scroll-thumb=""
          className="pointer-events-none absolute -right-1.5 w-0.75 rounded-full bg-(--color-border-strong)"
          style={{ top: `${Math.round(scrollThumb.top * 10_000) / 100}%`, height: `${Math.round(scrollThumb.height * 10_000) / 100}%` }}
        />
      )}
      </div>
    </div>
  )

  // The composer is an input field, so it keeps its one hairline (DESIGN.md
  // → Borders); everything inside it is borderless. ``@container`` lets the
  // run deck respond to the composer's own width (stacked chip under 520px).
  // Focus is a step along the border ramp rather than the blue input ring:
  // the composer holds focus nearly all the time, and a standing blue halo
  // on its warm border read as a stray colour. Its controls keep their own
  // focus rings. Stage: Raised (input paper light, card dark), 18px corners.
  const pillClassName = 'oa-composer-pill @container relative block w-full rounded-(--radius-composer) border border-(--color-border) bg-(--bg-input) dark:bg-(--bg-card) px-2.5 pt-3 pb-2 transition-[border-color] duration-(--motion-base) focus-within:border-(--color-border-strong)'

  const pill = (
    <div
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className={pillClassName}
      data-composer-pill=""
    >
      {messageSlot}
      {/* The run deck: what to add, how it runs, and Send. */}
      <div className="mt-2 flex w-full min-w-0 items-center gap-1" data-run-deck="">
        <div
          className="contents"
          onPointerDownCapture={keepKeyboard.onPointerDown}
          onMouseDownCapture={keepKeyboard.onMouseDown}
          onClick={isMobile ? refocusAfterTap : undefined}
        >
          {plusEl}
        </div>
        {/* Every control sits by the plus; only the microphone and Send (and its hints) on the right. */}
        {!talking && deck}
        {!talking && deckEnd}
        {!talking && <div className="min-w-0 flex-1" />}
        {sendBlockedReason && (
          // Why Send is off, beside it (mockup 4). Not a live region: the
          // box's ``aria-describedby`` is what announces it.
          <span id={blockedReasonId} data-composer-blocked-reason="" className="min-w-0 text-meta text-(--color-text-muted)">
            {sendBlockedReason}
          </span>
        )}
        {escStop.hint && <span role="status" className="oa-stage-fade shrink-0 whitespace-nowrap px-1 text-meta text-(--color-text-muted)">esc again to stop</span>}
        <VoiceButton
          dictation={dictation}
          disabled={disabled}
          className={actionBtnClass}
          keepKeyboard={keepKeyboard}
          refocusAfterTap={refocusAfterTap}
        />
        <SendButton
          hasMessage={hasMessage}
          isStreaming={isStreaming}
          stopPhase={stopPhase}
          disabled={disabled}
          sendBlockedReason={sendBlockedReason}
          onStop={onStop}
          submit={submit}
          keepKeyboard={keepKeyboard}
          refocusAfterTap={refocusAfterTap}
          isMobile={isMobile}
          isPhone={isPhone}
        />
      </div>
    </div>
  )

  return (
    <div className={floating ? '' : 'bg-(--bg-page) px-4 py-3'}>
      <div className={floating ? 'relative' : 'relative mx-auto max-w-3xl'}>
        {!filesBelow && filePreviews}
        {!filesBelow && pasteChips}
        {!filesBelow && feedbackChips}
        {!filesBelow && planChip}

        <InputComposerSuggestions
          menu={menu}
          activeIndex={activeIndex}
          optionRefs={optionRefs}
          onSelect={commit}
          suggestionsBelow={suggestionsBelow ?? filesBelow}
        />

        <div className="relative">
          {pill}
        </div>

        {filesBelow && filePreviews}
        {filesBelow && pasteChips}
        {filesBelow && feedbackChips}
        {filesBelow && planChip}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={buildAcceptString(capabilities)}
          onChange={handleFileSelect}
          className="hidden"
          aria-hidden="true"
        />
      </div>
    </div>
  )
})
