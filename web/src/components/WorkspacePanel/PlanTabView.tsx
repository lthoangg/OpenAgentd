/**
 * PlanTabView — the session plan as a review-dock tab (full-screen sheet on
 * mobile).
 *
 * The lead writes the plan with the ``plan`` tool and submits it with the
 * same tool (``submit: true``), which ends its turn. While the plan's current
 * revision is not approved, submitted or not, the footer offers Approve and
 * Reply in chat (``plan-review-state``); Approve waits while the agent works.
 * Selecting plan text offers Comment: each comment stays
 * anchored to its passage (highlighted in the plan, listed in the footer) and
 * Reply in chat moves them all into the chat composer as one chip, where the
 * user adds anything else and sends them as a normal message (it sends the
 * plan back, and the message shows in the chat). The chip's x
 * puts them back here. Approve waits until no comment is left unsent.
 * The user can also edit the plan here (or in any editor): the server notices
 * the change by content and tells the agent once.
 *
 * Beside Approve, "Approve and keep going" also starts a goal that runs the
 * plan turn after turn until a check confirms its Done when. Settings → Sessions
 * decides whether it starts ticked and the turn count it starts with; the
 * turns can be changed here for this plan. While it is on, Approve reads
 * "Approve and keep going (N turns)".
 *
 * Links and file-named code spans that point into the workspace open in the
 * dock: an HTML attachment (a mockup) in the Preview tab, anything else as a
 * file tab. Images (SVG diagrams) render inline through the media route.
 *
 * Everything from the plan's ``## Appendix`` heading on (implementation
 * detail) sits collapsed under the body. It stays in the DOM, so selecting
 * text in it, comment highlights, and jumping to a comment all work; jumping
 * to a passage in a closed Appendix opens it first.
 *
 * Plan / Changes (toolbar; a phone's ⋯ menu) switches the body to a diff
 * between two kept revisions (``PlanRevisionChanges``); the review footer
 * stays, so a revision can be approved from what changed in it.
 */
import { failureToast } from '@/lib/failure-toast'
import { useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, ExternalLink, FileText, MoreHorizontal, Pencil, Unlink } from 'lucide-react'
import type { SessionPlan } from '@/api/types'
import { Button, buttonVariants } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { CopyButton } from '@/components/ui/copy-button'
import { IconButton } from '@/components/ui/icon-button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { ErrorDetails } from '@/components/ui/error-details'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { EmptyState } from '@/components/ui/empty-state'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsMobile } from '@/hooks/use-mobile'
import { usePlatform } from '@/hooks/use-platform'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { useKeyboardOpen } from '@/hooks/use-keyboard-open'
import { dismissKeyboard } from '@/hooks/use-mobile-viewport'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { planStatus, planStatusTone, planSubmitted } from '@/lib/plan'
import { workStatusLabel } from '@/lib/work'
import { cn } from '@/lib/utils'
import { queryKeys } from '@/queries/keys'
import { isLiveGoal } from '@/lib/goal'
import { useSessionGoalQuery, useStartGoalMutation } from '@/queries/useSessionGoalQuery'
import { useUpdateSessionPlanMutation } from '@/queries/useUpdateSessionPlanMutation'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { useToastStore } from '@/stores/useToastStore'
import { formatCompactRelative, formatRelativeDate } from '@/utils/format'
import { workspaceRelativePath } from '@/utils/file-refs'
import { MarkdownBlock } from '@/utils/markdown'
import { FileRefContext, type FileRefOpener } from '../FileRefLink'
import { PlanAnswerKeys } from '../PlanReview/PlanAnswerKeys'
import { PlanApproveButtons, planApprovalKeysHint } from '../PlanReview/PlanApproveButtons'
import { PlanCommentsSendFailed, PlanCommentsSentLine, usePlanCommentsPost } from '../PlanReview/PlanCommentsSend'
import { PlanPhoneAnswers } from '../PlanReview/PlanPhoneAnswers'
import { PlanRevisionChanges } from '../PlanReview/PlanRevisionChanges'
import { closePlanChanges, showPlanChanges, usePlanChangesView } from '../PlanReview/plan-revisions'
import { CommentButton, CommentComposer, CommentList, showPassage, useCommentHighlights, usePassageInView } from '../PlanReview/PlanComments'
import { REVIEW_DECK_BUTTON_CLASS, ReviewDeck } from '../PlanReview/ReviewPill'
import { readAppendixOpen, splitPlanAppendix, writeAppendixOpen } from '../PlanReview/plan-appendix'
import {
  findTextRange,
  passageAnchor,
  usePlanSelection,
  usePlanReviewDraft,
  writePlanReviewDraft,
  type PlanReviewDraft,
  type PlanSelection,
} from '../PlanReview/plan-comments'
import type { PlanCommentsBlock, PlanCommentsHandoff } from '../PlanReview/plan-comments-block'
import { UNSENT_COMMENTS_HINT, usePlanCommentsInChat } from '../PlanReview/plan-comments-in-chat'
import { usePlanDecision } from '../PlanReview/usePlanDecision'
import { planReviewTarget } from '../PlanReview/plan-review-state'
import { READING, editorDraft, editorError, hasUnsavedEdits, isEditing, planEditorStep } from './plan-editor-state'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { usePhoneBarSlot } from './phone-bar-slot'

/** Mirrors the server's ``PLAN_MAX_CHARS``; the feedback limit lives with the review draft. */
export const PLAN_MAX_CHARS = 100_000

const HTML_FILE = /\.html?$/i

/** A phone's band for the comment being written and the selection's Comment, as the chat composer's: the page under a framed box. */
const FOOTER_BAND_MOBILE = 'shrink-0 bg-(--bg-page) px-2 pt-1.5 pb-safe'
/** The review's own band: a hairline over it, as there is no framed box to set it off. */
const REVIEW_BAND_MOBILE = 'shrink-0 border-t border-(--color-border-subtle) bg-(--bg-page) px-2 pt-2 pb-safe'
/** Desktop: the plan's own side padding (its body is ``px-4``), so the hint and the actions line up with its text. */
const REVIEW_BAND_DESKTOP = 'shrink-0 border-t border-(--color-border-subtle) bg-(--bg-page) px-4 pt-2 pb-3'

export { UNSENT_COMMENTS_HINT }
/** The footer's hint while nothing waits. */
export const REPLY_HINT = 'Select plan text to comment, or reply in chat'

/**
 * How long a touch selection is remembered after iOS collapses it, so a tap
 * on "Comment on selection" still sees it (the tap itself can clear the
 * selection before the click lands).
 */
const SELECTION_HOLD_MS = 400

interface ComposerState {
  quote: string
  /** Where the passage ends; null until the plan has laid out (a draft restored from storage). */
  anchor: PlanSelection | null
  text: string
}

function isConflict(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && (cause as { status?: unknown }).status === 409
}

export interface PlanTabViewProps {
  plan: SessionPlan | null
  sessionId: string | null
  /** Stop using the plan in this session (a workspace file stays). */
  onClearPlan?: () => void
  /** Open a workspace-relative path as a file tab. */
  onOpenFile?: (path: string) => void
  /** Open a workspace-relative HTML file in a Preview tab. */
  onOpenPreview?: (path: string) => void
  /** The workspace root, for links written as absolute paths. */
  workspace?: string | null
  /** Reply in chat: moves the review's comments into the chat composer and focuses it. */
  onSendPlanComments?: (handoff: PlanCommentsHandoff) => void
  /**
   * A phone's Send: posts the comments as the next message from here, so
   * the plan stays on screen. Resolves false when the message did not go.
   */
  onPostPlanComments?: (block: PlanCommentsBlock) => Promise<boolean>
}

/** How plan links open workspace files: HTML in Preview, the rest as file tabs. */
export function planFileOpener(
  workspace: string | null,
  onOpenFile?: (path: string) => void,
  onOpenPreview?: (path: string) => void,
): FileRefOpener | null {
  if (!onOpenFile && !onOpenPreview) return null
  const target = (path: string) => {
    const rel = workspaceRelativePath(path, workspace)
    if (!rel) return null
    if (HTML_FILE.test(rel) && onOpenPreview) return () => onOpenPreview(rel)
    return onOpenFile ? () => onOpenFile(rel) : null
  }
  return {
    canOpen: (ref) => target(ref.path) !== null,
    open: (ref) => target(ref.path)?.(),
  }
}

export function PlanTabView({ plan, sessionId, onClearPlan, onOpenFile, onOpenPreview, workspace = null, onSendPlanComments, onPostPlanComments }: PlanTabViewProps) {
  const agentWorking = useAgentStore((s) => isRunLive(s.sessionRun))
  // The plan's current revision, while it is not approved (submitted or not).
  const review = planReviewTarget(plan, sessionId, agentWorking)
  const reviewId = review?.id ?? null
  const { data: goalData } = useSessionGoalQuery(sessionId)
  // Approve and Keep going (see ``usePlanDecision``).
  const decision = usePlanDecision({ review, doneWhen: plan?.done_when })
  // Comments already moved to the chat composer and not yet sent.
  const commentsInChat = usePlanCommentsInChat((s) => s.block?.comments.length ?? 0)
  const startGoal = useStartGoalMutation()
  const queryClient = useQueryClient()
  const update = useUpdateSessionPlanMutation()
  const reducedMotion = useReducedMotion() ?? false
  // Mobile reviews dock the Comment action and the composer in the footer,
  // where they sit on the soft keyboard; the footer compacts while it is up.
  const mobile = useIsMobile()
  // A phone's canvas page: the plan's ⋯ goes in the navigation bar, whose
  // subtitle carries the status, so the tab draws no toolbar row of its own.
  const barSlot = usePhoneBarSlot()
  const keyboardOpen = useKeyboardOpen()
  const { os } = usePlatform()
  const rootRef = useRef<HTMLDivElement>(null)
  const commentIdPrefix = useId()
  const fileOpener = useMemo(() => planFileOpener(workspace, onOpenFile, onOpenPreview), [workspace, onOpenFile, onOpenPreview])

  // The editor: reading, editing a draft on the revision it opened (a newer
  // one on the server is a conflict until the user reopens it), or saving.
  const [planEditor, moveEditor] = useReducer(planEditorStep, READING)
  const editing = isEditing(planEditor)
  const draft = editorDraft(planEditor)
  const saveError = editorError(planEditor)
  const saving = planEditor.kind === 'saving'
  // Plan or Changes, kept per session so a transcript row can open a diff.
  const changesRange = usePlanChangesView((s) => (sessionId ? s.bySession[sessionId] : undefined))

  // Comments and overall feedback belong to one review; they survive the tab
  // unmounting (see ``usePlanReviewDraft``), the transcript card edits the
  // same draft, and a new review starts empty.
  const reviewDraft = usePlanReviewDraft(reviewId)
  // A half-written comment is kept with it: the draft's ``composer`` is its
  // one owner. Only where its passage ends on screen (the anchor, a layout
  // measure) is held here, for the quote it was measured for.
  const [anchored, setAnchored] = useState<{ quote: string; at: PlanSelection } | null>(null)
  const written = reviewDraft.composer ?? null
  const composer: ComposerState | null = written
    ? { quote: written.quote, text: written.text, anchor: anchored?.quote === written.quote ? anchored.at : null }
    : null
  const post = usePlanCommentsPost(reviewId, onPostPlanComments)
  const persist = (draft: PlanReviewDraft, open: ComposerState | null) => {
    if (!reviewId) return
    writePlanReviewDraft(reviewId, {
      comments: draft.comments,
      overall: draft.overall,
      composer: open ? { quote: open.quote, text: open.text } : null,
    })
  }
  const changeDraft = (next: PlanReviewDraft) => {
    persist(next, composer)
  }
  const changeComposer = (next: ComposerState | null) => {
    setAnchored(next?.anchor ? { quote: next.quote, at: next.anchor } : null)
    persist(reviewDraft, next)
  }

  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Switching to another tab unmounts this view; come back to the same place.
  const rememberScroll = useScrollMemory(sessionId ? `plan:${sessionId}:${plan?.path ?? ''}` : null, scrollRef)
  const commentInputRef = useRef<HTMLTextAreaElement>(null)
  const { selection, clear: clearSelection } = usePlanSelection(bodyRef, Boolean(review) && !editing && !composer)
  useCommentHighlights(bodyRef, editing ? [] : [...reviewDraft.comments.map((c) => c.quote), ...(composer ? [composer.quote] : [])])

  // Touch: hold the last selection briefly after it collapses, so the footer's
  // Comment action survives the tap that iOS may use to clear the selection.
  const [heldSelection, setHeldSelection] = useState<PlanSelection | null>(null)
  const pressingComment = useRef(false)
  useEffect(() => {
    if (!mobile) return
    if (selection) {
      setHeldSelection(selection)
      return
    }
    if (pressingComment.current) return
    const timer = window.setTimeout(() => setHeldSelection(null), SELECTION_HOLD_MS)
    return () => window.clearTimeout(timer)
  }, [mobile, selection])

  // A comment restored from a draft has no anchor yet: find its passage once
  // the plan has laid out (desktop floats the composer under it).
  const composerQuote = composer?.quote ?? null
  const composerAnchored = composer?.anchor != null
  useLayoutEffect(() => {
    if (!composerQuote || composerAnchored || mobile || !bodyRef.current) return
    const anchor = passageAnchor(bodyRef.current, composerQuote)
    if (anchor) setAnchored({ quote: composerQuote, at: anchor })
  }, [composerQuote, composerAnchored, mobile])

  usePassageInView(bodyRef, scrollRef, mobile ? composerQuote : null, keyboardOpen)

  // While typing on a phone, saved comments fold into a chip.
  const [showComments, setShowComments] = useState(false)
  const compactFooter = mobile && keyboardOpen
  // When the keyboard goes down, the chip folds, in the same render.
  const [compactSeen, setCompactSeen] = useState(compactFooter)
  if (compactSeen !== compactFooter) {
    setCompactSeen(compactFooter)
    if (!compactFooter) setShowComments(false)
  }

  const { copied, copy: copyToClipboard } = useCopyFeedback()
  const [confirmClear, setConfirmClear] = useState(false)

  const content = plan?.content ?? ''
  const parts = useMemo(() => splitPlanAppendix(content), [content])

  const appendixId = useId()
  const appendixRef = useRef<HTMLElement>(null)
  const [appendixFor, setAppendixFor] = useState(sessionId)
  const [appendixOpen, setAppendixOpen] = useState(() => readAppendixOpen(sessionId))
  if (appendixFor !== sessionId) {
    setAppendixFor(sessionId)
    setAppendixOpen(readAppendixOpen(sessionId))
  }
  const toggleAppendix = (open: boolean) => {
    setAppendixOpen(open)
    writeAppendixOpen(sessionId, open)
  }
  // A comment on Appendix text: open the Appendix, then scroll once it shows.
  const [pendingQuote, setPendingQuote] = useState<string | null>(null)
  useEffect(() => {
    if (!pendingQuote || !appendixOpen) return
    const frame = requestAnimationFrame(() => {
      showPassage(bodyRef.current, scrollRef.current, pendingQuote, reducedMotion)
      setPendingQuote(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [pendingQuote, appendixOpen, reducedMotion])
  const showComment = (quote: string) => {
    if (!appendixOpen && appendixRef.current && findTextRange(appendixRef.current, quote)) {
      toggleAppendix(true)
      setPendingQuote(quote)
      return
    }
    showPassage(bodyRef.current, scrollRef.current, quote, reducedMotion)
  }

  if (!plan) {
    return (
      <EmptyState
        icon={FileText}
        title="No plan yet"
        body="Ask the agent for a plan and it appears here for you to review."
      />
    )
  }

  const submitted = planSubmitted(plan)
  const status = planStatus(plan, submitted, { goal: goalData?.goal })
  const chipLabel = workStatusLabel(plan, submitted, { goal: goalData?.goal })
  // A server without plan revisions (v2) has no edit route.
  const canEdit = plan.revision !== undefined && Boolean(sessionId)
  const unsavedEdits = hasUnsavedEdits(planEditor, plan.content)
  const canDiff = Boolean(sessionId) && (plan.revision ?? 0) > 1
  const diffing = canDiff && changesRange !== undefined && !editing
  const setDiffing = (on: boolean) => {
    if (!sessionId) return
    if (on) showPlanChanges(sessionId)
    else closePlanChanges(sessionId)
  }
  const { comments, overall } = reviewDraft
  const pendingComment = composer?.text.trim() ? [{ quote: composer.quote, text: composer.text }] : []
  const unsentHere = comments.length + pendingComment.length
  // Approve waits for every comment to be sent: still here, or moved to the
  // chat composer and not sent yet.
  const approveHint = unsavedEdits
    ? 'Save or cancel your edits first'
    : agentWorking
      ? 'The agent is working. Approve once it stops'
    : pendingComment.length
      ? 'Add or cancel your comment first'
      : comments.length || commentsInChat
        ? UNSENT_COMMENTS_HINT
        : null
  // How to comment (selecting text is the only way in), then the keys that
  // answer. Desktop only: a phone's answers say why Approve waits themselves.
  const footerHint = approveHint ?? decision.keepGoingTurnsProblem
    ?? `${REPLY_HINT} · ${planApprovalKeysHint(os, decision.canKeepGoing)}`

  const startEditing = () => {
    moveEditor({ type: 'edit', content: plan.content, revision: plan.revision ?? 0 })
  }

  const save = () => {
    if (!sessionId || planEditor.kind !== 'editing') return
    moveEditor({ type: 'save' })
    update.mutate(
      { sessionId, content: planEditor.draft, baseRevision: planEditor.baseRevision },
      {
        onSuccess: () => moveEditor({ type: 'saved' }),
        onError: (cause) => {
          if (isConflict(cause)) {
            moveEditor({ type: 'conflict' })
            void queryClient.invalidateQueries({ queryKey: queryKeys.plan(sessionId) })
            useToastStore.getState().push({
              tone: 'error',
              title: 'The plan changed while you were editing',
              description: 'Copy your edits, then reopen the editor.',
            })
            return
          }
          moveEditor({ type: 'failed', message: cause instanceof Error && cause.message ? cause.message : "Couldn't save the plan." })
        },
      },
    )
  }

  const startComment = (from: PlanSelection | null = selection) => {
    if (!from) return
    const next = { quote: from.text, anchor: from, text: '' }
    window.getSelection()?.removeAllRanges()
    clearSelection()
    setHeldSelection(null)
    if (mobile) {
      // Render the docked composer and focus it inside this tap: iOS raises
      // the keyboard only for focus that happens within a user gesture.
      // Focus last: WebKit keeps the box's caret in the page selection, so
      // clearing the selection after focusing would drop focus again.
      flushSync(() => changeComposer(next))
      // No scroll: iOS scrolling the page to the box as the keyboard rises
      // shoved the whole shell (header and tabs) up.
      commentInputRef.current?.focus({ preventScroll: true })
    } else {
      changeComposer(next)
    }
  }

  const clearMobileSelection = () => {
    window.getSelection()?.removeAllRanges()
    clearSelection()
    setHeldSelection(null)
  }

  const addComment = () => {
    if (!composer?.text.trim()) return
    const id = `${commentIdPrefix}${Date.now().toString(36)}${comments.length}`
    const next = { ...reviewDraft, comments: [...comments, { id, quote: composer.quote, text: composer.text.trim() }] }
    setAnchored(null)
    persist(next, null)
    post.reset()
  }

  // Reply in chat: every comment (a half-written one included) and any
  // feedback left from the former feedback box move to the chat composer,
  // and the draft here empties. With none, it only takes the user there.
  const replyInChat = () => {
    if (!onSendPlanComments) return
    const all = [...comments.map(({ quote, text }) => ({ quote, text })), ...pendingComment.map(({ quote, text }) => ({ quote, text: text.trim() }))]
    const block = all.length > 0
      ? { path: plan.workspace_path ?? plan.path ?? null, revision: plan.revision ?? null, comments: all }
      : null
    setAnchored(null)
    persist({ comments: [], overall: '' }, null)
    onSendPlanComments({ block, text: overall })
  }

  // A phone's Send (PlanCommentsSend): the same comments as Reply in chat.
  const postComments = () => {
    const all = [...comments.map(({ quote, text }) => ({ quote, text })), ...pendingComment.map(({ quote, text }) => ({ quote, text: text.trim() }))]
    const block = { path: plan.workspace_path ?? plan.path ?? null, revision: plan.revision ?? null, comments: all }
    void post.send(block, () => {
      setAnchored(null)
      persist({ comments: [], overall }, null)
    })
  }

  const copy = () => {
    void copyToClipboard(content).then((ok) => {
      if (!ok) useToastStore.getState().push({ tone: 'error', title: "Couldn't copy the plan" })
    })
  }

  // An approved plan with a Done when and no goal on it can run as one later,
  // not only at the moment it is approved.
  const canRunAsGoal = Boolean(sessionId) && status === 'approved' && Boolean(plan.done_when?.trim()) && !isLiveGoal(goalData?.goal) && !review
  const runAsGoal = () => {
    if (!sessionId) return
    startGoal.mutate({ sessionId }, {
      onError: (err) => useToastStore.getState().push(failureToast("Couldn't start the goal", err)),
    })
  }

  const appendixButton = (
    <button
      type="button"
      aria-expanded={appendixOpen}
      aria-controls={appendixId}
      onClick={() => toggleAppendix(!appendixOpen)}
      className="flex w-full min-w-0 items-center gap-1.5 rounded-control py-1 text-left text-xs pointer-coarse:min-h-9"
    >
      <ChevronRight
        size={12}
        aria-hidden="true"
        className={cn('shrink-0 text-(--color-text-muted) motion-safe:transition-transform duration-(--motion-fast) ease-(--ease-out)', appendixOpen && 'rotate-90')}
      />
      <span className="shrink-0 font-semibold text-(--color-text)">{parts.title}</span>
      {parts.sections.length > 0 && (
        <span className="min-w-0 truncate text-(--color-text-subtle)">
          · {parts.sections.length} {parts.sections.length === 1 ? 'section' : 'sections'}
          {!appendixOpen && <span className="hidden sm:inline">: {parts.sections.join(', ')}</span>}
        </span>
      )}
    </button>
  )
  // The section names are the hint, for a summary too narrow to show them.
  const appendixToggle =
    parts.sections.length > 0 ? (
      <Tooltip className="w-full">
        <TooltipTrigger className="w-full" render={appendixButton} />
        <TooltipContent side="bottom">{parts.sections.join(' · ')}</TooltipContent>
      </Tooltip>
    ) : (
      appendixButton
    )

  // Phones: one More menu, so Run as goal and the actions all fit. On a
  // phone's canvas page it sits in the navigation bar, beside the "+".
  const moreMenu = mobile ? (
    <Dropdown
      trigger={<MoreHorizontal size={barSlot ? 20 : 14} aria-hidden="true" className={barSlot ? 'size-5' : undefined} />}
      aria-label="More plan actions"
      align="end"
      className={cn(
        buttonVariants({ variant: 'quiet', size: barSlot ? 'icon-sm' : 'icon-dense' }),
        '[&>svg]:hidden',
        barSlot && 'text-(--color-accent)!',
      )}
      panelClassName="w-48"
    >
      {[
        review && unsentHere > 0 && onSendPlanComments && (
          <DropdownItem key="reply" disabled={decision.submitting} onSelect={replyInChat}>{`Reply in chat (${unsentHere})`}</DropdownItem>
        ),
        canRunAsGoal && (
          <DropdownItem key="goal" disabled={startGoal.isPending} onSelect={runAsGoal}>Run as goal</DropdownItem>
        ),
        canDiff && !editing && (
          <DropdownItem key="changes" onSelect={() => setDiffing(!diffing)}>{diffing ? 'Show plan' : 'Show changes'}</DropdownItem>
        ),
        canEdit && !editing && <DropdownItem key="edit" onSelect={startEditing}>Edit plan</DropdownItem>,
        plan.workspace_path && onOpenFile && (
          <DropdownItem key="open" onSelect={() => onOpenFile(plan.workspace_path as string)}>Open file</DropdownItem>
        ),
        <DropdownItem key="copy" onSelect={copy}>{copied ? 'Copied' : 'Copy plan'}</DropdownItem>,
        onClearPlan && (
          <DropdownItem key="clear" onSelect={() => setConfirmClear(true)}>Clear plan…</DropdownItem>
        ),
      ].filter(Boolean)}
    </Dropdown>
  ) : null

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      {barSlot && moreMenu && createPortal(moreMenu, barSlot)}
      {onClearPlan && (
        <ConfirmDialog
          open={confirmClear}
          onOpenChange={setConfirmClear}
          title="Clear this plan?"
          description="The session stops following this plan and the agent no longer sees it. The plan file stays on disk."
          confirmLabel="Clear plan"
          onConfirm={onClearPlan}
        />
      )}
      {!barSlot && (
      <CanvasToolbar className="pr-1.5">
        <span className="text-xs text-(--color-text)">Plan</span>
        <Chip tone={planStatusTone(status)}>{chipLabel}</Chip>
        {plan.revision !== undefined && (
          <span className="shrink-0 font-mono text-meta tabular-nums text-(--color-text-muted)">rev {plan.revision}</span>
        )}
        <span
          className="hidden shrink-0 font-mono text-meta tabular-nums text-(--color-text-muted) sm:inline"
          title={`Updated ${formatRelativeDate(plan.updated_at)}`}
        >
          {formatCompactRelative(plan.updated_at)}
        </span>
        {canDiff && !editing && !mobile && (
          <SegmentedControl
            label="Show"
            size="sm"
            value={diffing ? 'changes' : 'plan'}
            onChange={(v) => setDiffing(v === 'changes')}
            options={[{ value: 'plan', label: 'Plan' }, { value: 'changes', label: 'Changes' }]}
          />
        )}
        <span className="min-w-0 flex-1" aria-hidden="true" />
        {canRunAsGoal && !mobile && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button type="button" size="xs" variant="quiet" onClick={runAsGoal} disabled={startGoal.isPending}>
                  Run as goal
                </Button>
              }
            />
            <TooltipContent side="bottom">
              {`The agent works through the plan turn after turn until a check confirms its Done when, up to ${decision.defaultTurns} turns (Settings → Sessions).`}
            </TooltipContent>
          </Tooltip>
        )}
        {moreMenu}
        {!mobile && canEdit && !editing && (
          <IconButton label="Edit plan" onClick={startEditing}>
            <Pencil aria-hidden="true" />
          </IconButton>
        )}
        {!mobile && plan.workspace_path && onOpenFile && (
          <IconButton label="Open file" onClick={() => onOpenFile(plan.workspace_path as string)}>
            <ExternalLink aria-hidden="true" />
          </IconButton>
        )}
        {!mobile && <CopyButton label="Copy plan" size="toolbar" text={content} />}
        {!mobile && onClearPlan && (
          <IconButton
            label="Clear plan…"
            onClick={() => setConfirmClear(true)}
          >
            <Unlink aria-hidden="true" />
          </IconButton>
        )}
      </CanvasToolbar>
      )}

      {editing ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
          <Textarea
            aria-label="Plan Markdown"
            value={draft}
            maxLength={PLAN_MAX_CHARS}
            onChange={(event) => moveEditor({ type: 'type', draft: event.target.value })}
            spellCheck={false}
            className="min-h-0 flex-1 resize-none font-mono field-sizing-fixed"
          />
          {saveError && (
            <p role="alert" className="text-meta text-(--color-error)">{saveError}</p>
          )}
          <div className="flex shrink-0 items-center justify-end gap-2">
            <Button type="button" variant="quiet" size="sm" onClick={() => moveEditor({ type: 'cancel' })} disabled={saving}>
              Cancel
            </Button>
            <Button type="button" variant="primary" size="sm" onClick={save} disabled={saving || !draft.trim()}>
              Save
            </Button>
          </div>
        </div>
      ) : diffing && sessionId && plan.revision !== undefined ? (
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y">
          <PlanRevisionChanges
            sessionId={sessionId}
            plan={{ ...plan, revision: plan.revision }}
            range={changesRange ?? { from: null, to: null }}
            onRange={(range) => showPlanChanges(sessionId, range)}
          />
        </div>
      ) : (
        <div ref={rememberScroll} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y">
          {/* `oa-reading` (index.css): a maximized dock widens tables, code
              and diagrams while prose keeps its measure. */}
          <div ref={bodyRef} className="oa-reading relative mx-auto max-w-3xl px-4 py-3">
            <FileRefContext.Provider value={fileOpener}>
              <MarkdownBlock content={parts.body} sessionId={sessionId ?? undefined} />
              {parts.appendix !== null && (
                <div className="oa-reading-measure mt-5 border-t border-(--color-border-subtle) pt-2 text-sm">
                  {appendixToggle}
                  <section id={appendixId} ref={appendixRef} hidden={!appendixOpen} aria-label={parts.title} className="pt-1">
                    <MarkdownBlock content={parts.appendix} sessionId={sessionId ?? undefined} />
                  </section>
                </div>
              )}
            </FileRefContext.Provider>
            {selection && review && !composer && !mobile && <CommentButton selection={selection} onComment={() => startComment()} />}
            {composer && review && !mobile && (
              <CommentComposer
                anchor={composer.anchor}
                quote={composer.quote}
                text={composer.text}
                onChange={(text) => changeComposer({ ...composer, text })}
                onAdd={addComment}
                onCancel={() => changeComposer(null)}
                scrollRef={scrollRef}
              />
            )}
          </div>
        </div>
      )}

      {mobile && post.outcome === 'sent' && <PlanCommentsSentLine />}
      {review && mobile && composer ? (
        // Mobile: the comment being written docks here, on the keyboard.
        <div className={FOOTER_BAND_MOBILE}>
          <CommentComposer
            docked
            anchor={null}
            quote={composer.quote}
            text={composer.text}
            onChange={(text) => changeComposer({ ...composer, text })}
            onAdd={addComment}
            onCancel={() => changeComposer(null)}
            scrollRef={scrollRef}
            textareaRef={commentInputRef}
          />
        </div>
      ) : review && mobile && !editing && heldSelection ? (
        // Mobile: selected plan text offers Comment here, clear of the
        // selection handles and the system menu iOS draws over the text.
        <div className={FOOTER_BAND_MOBILE}>
          <div className="flex w-full items-center gap-2">
            <Button type="button" variant="quiet" size="sm" onClick={clearMobileSelection}>
              Clear
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="flex-1 gap-1.5"
              // Keep the selection and the hold alive through the tap.
              onPointerDown={(event) => {
                event.preventDefault()
                pressingComment.current = true
              }}
              onPointerCancel={() => { pressingComment.current = false }}
              onClick={() => {
                pressingComment.current = false
                startComment(heldSelection)
              }}
              aria-label="Comment on selection"
            >
              Comment on selection
            </Button>
          </div>
        </div>
      ) : review && (
        // What waits on the review sits above the actions (comments, the
        // turns, a hint). Feedback is written in the chat composer, so there
        // is no box here: Reply in chat takes the comments there. On a phone
        // the deck keeps to one row that fits a 320pt screen. The band runs
        // the dock's width; its content keeps the plan's column
        // (``oa-review-column``, index.css), so a wide or maximized dock does
        // not stretch it across the screen.
        <div data-plan-review-footer="" className={mobile ? REVIEW_BAND_MOBILE : REVIEW_BAND_DESKTOP}>
          <PlanAnswerKeys decision={decision} blocked={approveHint !== null} within={rootRef} />
          <div className="oa-review-column @container space-y-1.5">
            {comments.length > 0 && (!compactFooter || showComments) && (
              <CommentList
                comments={comments}
                onShow={(comment) => showComment(comment.quote)}
                onRemove={(comment) => changeDraft({ ...reviewDraft, comments: comments.filter((c) => c.id !== comment.id) })}
              />
            )}
            {mobile && post.outcome === 'failed' && <PlanCommentsSendFailed />}
            {compactFooter && comments.length > 0 && (
              <button
                type="button"
                aria-expanded={showComments}
                // Keep focus (and the keyboard) where it is.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => setShowComments((open) => !open)}
                className="inline-flex items-center gap-1 rounded-full bg-(--bg-key) px-3 py-0.5 text-meta text-(--color-text-2) pointer-coarse:min-h-9"
              >
                {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
                <ChevronRight
                  size={12}
                  aria-hidden="true"
                  className={cn('motion-safe:transition-transform duration-(--motion-fast) ease-(--ease-out)', showComments ? '-rotate-90' : 'rotate-90')}
                />
              </button>
            )}
            {/* Its own line, so the actions keep to one row in a narrow dock.
                A phone has no line: Approve says why it waits itself. */}
            {!mobile && <p className="text-meta text-(--color-text-muted)">{footerHint}</p>}
            {decision.error && (
              <div>
                <p role="alert" className="text-meta text-(--color-error)">{decision.error}</p>
                <ErrorDetails of="the plan answer" error={decision.errorDetail} />
              </div>
            )}
            {mobile ? (
              // Two full-width answers under the thumb (PlanPhoneAnswers).
              <PlanPhoneAnswers
                decision={decision}
                blockedBy={approveHint}
                unsent={unsentHere}
                onSend={onPostPlanComments ? postComments : undefined}
                onReplyInChat={onSendPlanComments ? replyInChat : undefined}
                onApprove={dismissKeyboard}
              />
            ) : (
              // One row at the end: Reply in chat, Approve, Approve and keep
              // going (its turns behind its ⌄).
              <ReviewDeck className="mt-0 flex-wrap justify-end">
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  className={cn('min-w-0', REVIEW_DECK_BUTTON_CLASS)}
                  title={unsentHere > 0 ? 'Move your comments to the chat box, then send them from there' : 'Write what should change in the chat box'}
                  disabled={decision.submitting || !onSendPlanComments}
                  onClick={replyInChat}
                >
                  <span className="truncate">{unsentHere > 0 ? `Reply in chat (${unsentHere})` : 'Reply in chat'}</span>
                </Button>
                <PlanApproveButtons decision={decision} blocked={approveHint !== null} buttonClassName={REVIEW_DECK_BUTTON_CLASS} />
              </ReviewDeck>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
