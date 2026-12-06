// size-ceiling: 828 — the composer's wiring: move the imperative handle (lines ~320-420) into its own hook
// Not compiled: the React Compiler skipped InputComposer (a ref read in
// render) before its split; compiling it is a change of its own to verify.
'use no memo'
import { useRef, useState, useCallback, useImperativeHandle, forwardRef, useEffect, type ReactNode } from 'react'
import { Paperclip } from 'lucide-react'
import { FilePreviewStrip } from '../FilePreviewStrip'
import { Collapsible } from '@/components/ui/collapsible'
import { DesignFeedbackStrip } from '../DesignFeedbackViews'
import { PlanCommentsChip } from '../PlanReview/PlanCommentsViews'
import { mergePlanComments, type PlanCommentsBlock } from '../PlanReview/plan-comments-block'
import { composeMessageBlocks, splitMessageBlocks } from './blocks'
import { findActiveMention, type FileRef } from './mentions'
import { useCommittedMentions } from './committedMentions'
import { COMPOSER_TEXT_CLASS, MentionOverlay } from './overlay'
import { findActiveSnippet } from './helpers'
import { InputComposerSuggestions } from './suggestions'
import { useInputComposerSuggestionEngine } from './suggestionEngine'
import { composerMaxHeight, useComposerScrollThumb, useTextareaAutosize } from './autosize'
import type { SlashCommand, SnippetCommand } from './commands'
import type { AgentCapabilities, SessionInteractionMode } from '@/api/types'
import { buildAcceptString } from './files'
import { useInputComposerAttachments } from './attachments'
import { useKeepKeyboard } from './keepKeyboard'
import { cn } from '@/lib/utils'
import { designFeedbackMentions, type DesignFeedback } from '@/lib/design-feedback'
import { usePromptHistory } from './history'
import { useIsMobile } from '@/hooks/use-mobile'
import { focusQuietly } from '@/lib/focus/quiet'
import { selectionHapticFeedback } from '@/lib/haptics'
import { useIsPhone } from '@/hooks/use-is-phone'
import { deliveryForKey, type SendDelivery } from './deliveries'
import { SendButton } from './sendButton'
import { SessionModeToggle } from '../SessionModeToggle'
import type { ComposerActions } from '../composer/PlusMenu'
import { useComposerActions } from './plusActions'
import type { StopKind } from '@/stores/useAgentStore/run-state'

// Re-export the public type so callers can import ``FileRef`` from this module
// alongside the component. (The helper ``findActiveMention`` is imported from
// './mentions' directly to keep this file free of non-component
// runtime exports — react-refresh requirement.)
export type { FileRef } from './mentions'

export interface InputComposerProps {
  onSubmit: (message: string, files?: File[], mentionedFiles?: string[], delivery?: SendDelivery) => void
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
  interactionMode?: SessionInteractionMode
  /** True while `interactionMode` is a queued switch waiting on the active turn. */
  interactionModePending?: boolean
  onInteractionModeChange?: (mode: SessionInteractionMode) => void
  interactionModeDisabled?: boolean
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
  /** Called whenever the current unsent text changes. */
  onValueChange?: (value: string) => void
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
  setValue: (text: string) => void
  /**
   * ``paragraph`` puts a blank line, rather than a space, before the text.
   * ``mentions`` registers ``@path`` tokens inside ``text`` as committed
   * mentions, so they render as chips and the backend attaches the files.
   */
  appendValue: (text: string, options?: { paragraph?: boolean; mentions?: readonly string[] }) => void
  /** Attach design feedback from a Browser tab as a removable chip. */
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
  interactionMode = 'code',
  interactionModePending = false,
  onInteractionModeChange,
  interactionModeDisabled = false,
  floating = false,
  filesBelow = false,
  suggestionsBelow,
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

  /** Last submitted draft, held only until the send is confirmed or restored. */
  const lastSubmissionRef = useRef<{
    value: string
    files: File[]
    mentions: string[]
    designFeedback: DesignFeedback[]
    planComments: PlanCommentsBlock | null
  } | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isMobile = useIsMobile()

  // Height-to-content resizing. See autosize.ts.
  const {
    resize,
    scheduleResize,
    resizeAfterLayout,
    resetHeightNow,
  } = useTextareaAutosize(textareaRef)
  // Desktop only: a phone's box keeps its own scroll indicator.
  const scrollThumb = useComposerScrollThumb(textareaRef, !isMobile, value)

  // Committed ``@mention`` tokens, selected and deleted whole (committedMentions.ts).
  const { mentions, setMentions, selectWholeMention, handleAtomicMentionDeletion } = useCommittedMentions({
    value,
    setValue,
    textareaRef,
    resize,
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
    resize,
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
    designFeedback,
    hasPlanComments: planComments !== null,
    setValue,
    setDesignFeedback,
    setPlanComments,
    setMentionRange,
    setSnippetRange,
    resize,
    textareaRef,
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

  useImperativeHandle(ref, () => ({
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
    setValue: (text: string) => {
      // A restored message's blocks come back as chips.
      const split = splitMessageBlocks(text)
      setValue(split.text)
      setDesignFeedback(split.designFeedback)
      setPlanComments(split.planComments)
      resetDraftState()
      // Recalculate height after injecting text programmatically — see
      // ``resizeAfterLayout`` for why this must wait two frames.
      resizeAfterLayout()
    },
    appendValue: (text: string, options?: { paragraph?: boolean; mentions?: readonly string[] }) => {
      const split = splitMessageBlocks(text)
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
        requestAnimationFrame(() => {
          el?.setSelectionRange(start + text.length, start + text.length)
          resize()
        })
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
      if (value.trim().length > 0 || files.length > 0 || designFeedback.length > 0 || planComments) return

      setValue(snapshot.value)
      setFiles(snapshot.files)
      setMentions(snapshot.mentions)
      setDesignFeedback(snapshot.designFeedback)
      setPlanComments(snapshot.planComments)
      resetDraftState()
      resizeAfterLayout(() => textareaRef.current?.focus())
    },
  }))

  const setTextareaRef = useCallback((node: HTMLTextAreaElement | null) => {
    textareaRef.current = node
  }, [])

  const submit = useCallback((delivery: SendDelivery = 'steer') => {
    if (disabled || sendBlockedReason) return
    const trimmed = value.trim()
    const hasFeedback = designFeedback.length > 0 || planComments !== null
    if (trimmed.length === 0 && files.length === 0 && !hasFeedback) return
    if (isStreaming && trimmed.length === 0 && !hasFeedback) return

    // Snapshot everything the clear below is about to throw away, so a
    // failed send can hand it back (see ``restoreLastSubmission``).
    lastSubmissionRef.current = { value: trimmed, files, mentions, designFeedback, planComments }

    // Design feedback and plan comments are written after the typed text (so
    // slash commands still lead), and design sources become mentions.
    const message = composeMessageBlocks(trimmed, designFeedback, planComments)
    const allMentions = [...new Set([...mentions, ...designFeedback.flatMap(designFeedbackMentions)])]

    onSubmit(
      message,
      files.length > 0 ? files : undefined,
      allMentions.length > 0 ? allMentions : undefined,
      delivery,
    )
    rememberPrompt(message)
    setValue('')
    setFiles([])
    setMentions([])
    setDesignFeedback([])
    setPlanComments(null)
    resetDraftState()
    setMenuIndex(0)

    // Reset the visible height synchronously — see ``resetHeightNow`` for
    // why this can't wait for the next animation frame.
    resetHeightNow()
  }, [disabled, sendBlockedReason, value, files, isStreaming, onSubmit, mentions, designFeedback, planComments, rememberPrompt, resetDraftState, resetHeightNow, setFiles, setMentions, setMenuIndex])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return

    // Word-by-word caret movement (Alt/Ctrl+Arrow) is native textarea
    // behaviour; `onSelect` keeps the mention picker in sync afterwards.
    if (handleAtomicMentionDeletion(e)) return
    if (handleMenuKeyDown(e)) return
    if (handleHistoryKeyDown(e)) return

    if (
      e.key === 'Tab' &&
      !e.repeat &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      onInteractionModeChange &&
      !interactionModeDisabled
    ) {
      e.preventDefault()
      selectionHapticFeedback()
      onInteractionModeChange(interactionMode === 'code' ? 'plan' : 'code')
      return
    }

    if (e.key === 'Enter' && !e.shiftKey && !isMobile) {
      e.preventDefault()
      submit(isStreaming ? deliveryForKey(e) : 'steer')
    }
  }

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value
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
  // Design feedback or plan comments alone are a sendable message.
  const hasMessage = hasText || designFeedback.length > 0 || planComments !== null
  useEffect(() => {
    // Drafts include the blocks, so a restored draft brings the chips back.
    onValueChange?.(designFeedback.length > 0 || planComments ? composeMessageBlocks(value, designFeedback, planComments) : value)
  }, [onValueChange, value, designFeedback, planComments])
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
    'relative touch-hit flex size-8 shrink-0 items-center justify-center rounded-sm text-(--color-text-muted) transition-[color,background-color,scale] duration-(--motion-instant) hover:bg-(--bg-key) hover:text-(--color-text) active:bg-(--color-border-subtle) dark:active:bg-(--color-border) pointer-coarse:active:scale-90 motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-50 md:size-7 pointer-coarse:size-9'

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
    clearPlanComments: removePlanComments,
    resetDraftState,
    setMentionRange,
    setSnippetRange,
    resize,
    resizeAfterLayout,
    onFileRefsNeeded,
  })

  const plusEl = renderPlus ? renderPlus(composerActions) : (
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
  const activeOptionId = menu ? `${menu.id}-option-${activeIndex}` : undefined

  // A phone keeps Send one pill (sendButton.tsx) and the context ring with the run controls.
  const isPhone = useIsPhone()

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
        onPaste={handlePaste}
        onFocus={(e) => {
          onFocus?.()
          if (findActiveMention(value, e.currentTarget.selectionStart ?? value.length)) onFileRefsNeeded?.()
        }}
        onBlur={() => {
          const empty = value.trim().length === 0 && files.length === 0 && designFeedback.length === 0 && !planComments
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
          'block w-full resize-none scrollbar-none overscroll-contain bg-transparent p-0 align-middle break-words caret-(--color-text) placeholder-(--color-text-muted) selection:bg-(--color-accent)/30 selection:text-(--color-text) outline-none focus:outline-none focus-visible:outline-none disabled:opacity-50',
          // Shared with the mirror, so the caret stays on the painted text.
          COMPOSER_TEXT_CLASS,
          isComposing ? 'text-(--color-text)' : 'text-transparent',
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
          {onInteractionModeChange && (
            <SessionModeToggle
              mode={interactionMode}
              pending={interactionModePending}
              onChange={onInteractionModeChange}
              disabled={interactionModeDisabled}
            />
          )}
        </div>
        {/* Context and model on the right; a phone keeps them by the mode, away from Send. */}
        {isPhone && deck}
        {isPhone && deckEnd}
        <div className="min-w-0 flex-1" />
        {!isPhone && deckEnd}
        {!isPhone && deck}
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
