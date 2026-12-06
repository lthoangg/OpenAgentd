/**
 * PlanTabView — the session plan as a review-dock tab (full-screen sheet on
 * mobile).
 *
 * The lead writes the plan with the ``plan`` tool and submits it with the
 * same tool (``submit: true``); while that review is open the footer offers Approve and
 * Reply in chat. Selecting plan text offers Comment: each comment stays
 * anchored to its passage (highlighted in the plan, listed in the footer) and
 * Reply in chat moves them all into the chat composer as one chip, where the
 * user adds anything else and sends them as a normal message (the review
 * closes as superseded, and the message shows in the chat). The chip's x
 * puts them back here. Approve waits until no comment is left unsent.
 * The user can also edit the plan here (or in any editor): the server notices
 * the change by content and tells the agent once.
 *
 * Beside Approve, "Keep going until done" also starts a goal that runs the
 * plan turn after turn until a check confirms its Done when. Settings → Sessions
 * decides whether it starts ticked and the turn count it starts with; the
 * turns can be changed here for this plan. While it is on, Approve reads
 * "Approve and keep going (N turns)".
 *
 * Links and file-named code spans that point into the workspace open in the
 * dock: an HTML attachment (a mockup) in the Browser tab, anything else as a
 * file tab. Images (SVG diagrams) render inline through the media route.
 *
 * Everything from the plan's ``## Appendix`` heading on (implementation
 * detail) sits collapsed under the body. It stays in the DOM, so selecting
 * text in it, comment highlights, and jumping to a comment all work; jumping
 * to a passage in a closed Appendix opens it first.
 */
import { failureToast } from '@/lib/failure-toast'
import { useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, Copy, ExternalLink, FileText, MessageSquarePlus, MoreHorizontal, Pencil, Unlink } from 'lucide-react'
import type { SessionPlan, TodoItem } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Dropdown, DropdownItem } from '@/components/ui/dropdown'
import { EmptyState } from '@/components/ui/empty-state'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsMobile } from '@/hooks/use-mobile'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { useKeyboardOpen } from '@/hooks/use-keyboard-open'
import { dismissKeyboard } from '@/hooks/use-mobile-viewport'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { planStatus, type PlanStatus } from '@/lib/plan'
import { workStatusLabel } from '@/lib/work'
import { cn } from '@/lib/utils'
import { queryKeys } from '@/queries/keys'
import { isLiveGoal } from '@/lib/goal'
import { useSessionGoalQuery, useStartGoalMutation } from '@/queries/useSessionGoalQuery'
import { useUpdateSessionPlanMutation } from '@/queries/useUpdateSessionPlanMutation'
import { useAgentStore } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { useToastStore } from '@/stores/useToastStore'
import { formatCompactRelative, formatRelativeDate } from '@/utils/format'
import { workspaceRelativePath } from '@/utils/file-refs'
import { MarkdownBlock } from '@/utils/markdown'
import { FileRefContext, type FileRefOpener } from '../FileRefLink'
import { KeepGoingControl, KeepGoingToggle } from '../PlanReview/KeepGoingControl'
import { PlanCommentsSendRow, PlanCommentsSentLine, usePlanCommentsPost } from '../PlanReview/PlanCommentsSend'
import { CommentButton, CommentComposer, CommentList, showPassage, useCommentHighlights } from '../PlanReview/PlanComments'
import { REVIEW_DECK_BUTTON_CLASS, ReviewDeck } from '../PlanReview/ReviewPill'
import { readAppendixOpen, splitPlanAppendix, writeAppendixOpen } from '../PlanReview/plan-appendix'
import {
  findTextRange,
  forgetPlanReviewDraft,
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
import { DOCK_ACTION_BUTTON_CLASS } from './dock-tab-styles'
import { READING, editorDraft, editorError, hasUnsavedEdits, isEditing, planEditorStep } from './plan-editor-state'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

/** Mirrors the server's ``PLAN_MAX_CHARS``; the feedback limit lives with the review draft. */
export const PLAN_MAX_CHARS = 100_000

const STATUS_CHIP_CLASS: Record<PlanStatus, string> = {
  review: 'bg-(--color-warning-subtle) text-(--accent-orange-text)',
  approved: 'bg-(--color-success-subtle) text-(--accent-green-text)',
  done: 'bg-(--color-success-subtle) text-(--accent-green-text)',
  changed: 'bg-(--bg-key) text-(--color-text-muted)',
  draft: 'bg-(--bg-key) text-(--color-text-muted)',
}

const HTML_FILE = /\.html?$/i

/** A phone's band for the comment being written and the selection's Comment, as the chat composer's: the page under a framed box. */
const FOOTER_BAND_MOBILE = 'shrink-0 bg-(--bg-page) px-2 pt-1.5 pb-safe'
/** The review's own band: a hairline over it, as there is no framed box to set it off. */
const REVIEW_BAND_MOBILE = 'shrink-0 border-t border-(--color-border-subtle) bg-(--bg-page) px-2 pt-2 pb-safe'
const REVIEW_BAND_DESKTOP = 'shrink-0 border-t border-(--color-border-subtle) bg-(--bg-page) px-3 pt-2 pb-3'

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

function ToolbarAction({
  label,
  tooltip,
  onClick,
  disabled,
  children,
}: {
  label: string
  tooltip?: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button type="button" onClick={onClick} disabled={disabled} className={DOCK_ACTION_BUTTON_CLASS} aria-label={label}>
            {children}
          </button>
        }
      />
      <TooltipContent side="bottom">{tooltip ?? label}</TooltipContent>
    </Tooltip>
  )
}

export interface PlanTabViewProps {
  plan: SessionPlan | null
  sessionId: string | null
  /** Stop using the plan in this session (a workspace file stays). */
  onClearPlan?: () => void
  /** Open a workspace-relative path as a file tab. */
  onOpenFile?: (path: string) => void
  /** Open a workspace-relative HTML file in a Browser tab. */
  onOpenPreview?: (path: string) => void
  /** The workspace root, for links written as absolute paths. */
  workspace?: string | null
  /** The task board, so a plan whose tasks are all finished reads Done. */
  todos?: readonly TodoItem[]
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

export function PlanTabView({ plan, sessionId, onClearPlan, onOpenFile, onOpenPreview, workspace = null, todos, onSendPlanComments, onPostPlanComments }: PlanTabViewProps) {
  const pendingQuestion = useAgentStore((s) => openQuestion(s))
  const review = pendingQuestion?.kind === 'plan_review' ? pendingQuestion : null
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
  const keyboardOpen = useKeyboardOpen()
  const commentIdPrefix = useId()
  const fileOpener = useMemo(() => planFileOpener(workspace, onOpenFile, onOpenPreview), [workspace, onOpenFile, onOpenPreview])

  // The editor: reading, editing a draft on the revision it opened (a newer
  // one on the server is a conflict until the user reopens it), or saving.
  const [planEditor, moveEditor] = useReducer(planEditorStep, READING)
  const editing = isEditing(planEditor)
  const draft = editorDraft(planEditor)
  const saveError = editorError(planEditor)
  const saving = planEditor.kind === 'saving'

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
  const previousReview = useRef(reviewId)
  const post = usePlanCommentsPost(reviewId, onPostPlanComments)
  useEffect(() => {
    const previous = previousReview.current
    if (previous && previous !== reviewId) forgetPlanReviewDraft(previous)
    previousReview.current = reviewId
  }, [reviewId])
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

  // Mobile: keep the passage being commented on in view above the docked
  // composer, again once the keyboard has resized the plan.
  useEffect(() => {
    if (!mobile || !composerQuote) return
    const frame = requestAnimationFrame(() => {
      showPassage(bodyRef.current, scrollRef.current, composerQuote, true)
    })
    return () => cancelAnimationFrame(frame)
  }, [mobile, composerQuote, keyboardOpen])

  // While typing on a phone, saved comments fold into a chip.
  const [showComments, setShowComments] = useState(false)
  const compactFooter = mobile && keyboardOpen
  useEffect(() => {
    if (!compactFooter) setShowComments(false)
  }, [compactFooter])
  // Focus in the turns field keeps its row mounted: unmounting a focused input
  // closes the keyboard that just opened for it.
  const [turnsFocused, setTurnsFocused] = useState(false)
  const showKeepGoing = !compactFooter || turnsFocused
  useEffect(() => {
    if (!compactFooter) setTurnsFocused(false)
  }, [compactFooter])

  const [copied, setCopied] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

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
        body="In Plan the agent writes its plan here for you to review."
      />
    )
  }

  const status = planStatus(plan, Boolean(review), { todos, goal: goalData?.goal })
  const chip = { label: workStatusLabel(plan, Boolean(review), { todos, goal: goalData?.goal }), className: STATUS_CHIP_CLASS[status] }
  // A server without plan revisions (v2) has no edit route.
  const canEdit = plan.revision !== undefined && Boolean(sessionId)
  const unsavedEdits = hasUnsavedEdits(planEditor, plan.content)
  const { comments, overall } = reviewDraft
  const pendingComment = composer?.text.trim() ? [{ quote: composer.quote, text: composer.text }] : []
  const unsentHere = comments.length + pendingComment.length
  // Approve waits for every comment to be sent: still here, or moved to the
  // chat composer and not sent yet.
  const approveHint = unsavedEdits
    ? 'Save or cancel your edits first'
    : pendingComment.length
      ? 'Add or cancel your comment first'
      : comments.length || commentsInChat
        ? UNSENT_COMMENTS_HINT
        : decision.turnsProblem
  const footerHint = approveHint ?? REPLY_HINT

  const approve = () => {
    if (mobile) dismissKeyboard()
    decision.approve()
  }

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
      ? { path: plan.workspace_path ?? plan.path ?? null, revision: review?.planRevision ?? plan.revision ?? null, comments: all }
      : null
    setAnchored(null)
    persist({ comments: [], overall: '' }, null)
    onSendPlanComments({ block, text: overall })
  }

  // A phone's Send (PlanCommentsSend): the same comments as Reply in chat.
  const postComments = () => {
    const all = [...comments.map(({ quote, text }) => ({ quote, text })), ...pendingComment.map(({ quote, text }) => ({ quote, text: text.trim() }))]
    const block = { path: plan.workspace_path ?? plan.path ?? null, revision: review?.planRevision ?? plan.revision ?? null, comments: all }
    void post.send(block, () => {
      setAnchored(null)
      persist({ comments: [], overall }, null)
    })
  }

  const copy = () => {
    void navigator.clipboard?.writeText(content).then(() => setCopied(true), () => {})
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
      className="flex w-full min-w-0 items-center gap-1.5 rounded-sm py-1 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring) pointer-coarse:min-h-9"
    >
      <ChevronRight
        size={12}
        aria-hidden="true"
        className={cn('shrink-0 text-(--color-text-muted) motion-safe:transition-transform duration-(--motion-fast)', appendixOpen && 'rotate-90')}
      />
      <span className="shrink-0 font-medium text-(--color-text)">{parts.title}</span>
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

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-(--spacing-toolbar) shrink-0 items-center gap-2 border-b border-(--color-border-subtle) pl-3 pr-1.5">
        <span className="text-xs font-medium text-(--color-text)">Plan</span>
        <span className={cn('inline-flex h-5 shrink-0 items-center rounded-full px-2 text-meta font-medium', chip.className)}>
          {chip.label}
        </span>
        {plan.revision !== undefined && (
          <span className="shrink-0 font-mono text-meta tabular-nums text-(--color-text-subtle)">rev {plan.revision}</span>
        )}
        <span
          className="hidden shrink-0 font-mono text-meta tabular-nums text-(--color-text-subtle) sm:inline"
          title={`Updated ${formatRelativeDate(plan.updated_at)}`}
        >
          {formatCompactRelative(plan.updated_at)}
        </span>
        <span className="min-w-0 flex-1" aria-hidden="true" />
        {canRunAsGoal && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button type="button" size="xs" variant="ghost" onClick={runAsGoal} disabled={startGoal.isPending}>
                  Run as goal
                </Button>
              }
            />
            <TooltipContent side="bottom">
              {`The agent works through the plan turn after turn until a check confirms its Done when, up to ${decision.defaultTurns} turns (Settings → Sessions).`}
            </TooltipContent>
          </Tooltip>
        )}
        {mobile ? (
          // Phones: one More menu, so Run as goal and the actions all fit.
          <Dropdown
            trigger={<MoreHorizontal size={14} aria-hidden="true" />}
            aria-label="More plan actions"
            align="end"
            className={cn(DOCK_ACTION_BUTTON_CLASS, 'justify-center border-0 bg-transparent p-0 [&>svg]:hidden')}
            panelClassName="w-48"
          >
            {[
              canEdit && !editing && <DropdownItem key="edit" onSelect={startEditing}>Edit plan</DropdownItem>,
              plan.workspace_path && onOpenFile && (
                <DropdownItem key="open" onSelect={() => onOpenFile(plan.workspace_path as string)}>Open file</DropdownItem>
              ),
              <DropdownItem key="copy" onSelect={copy}>{copied ? 'Copied' : 'Copy plan'}</DropdownItem>,
              onClearPlan && (
                <DropdownItem key="clear" disabled={Boolean(review)} onSelect={() => setConfirmClear(true)}>Clear plan…</DropdownItem>
              ),
            ].filter(Boolean)}
          </Dropdown>
        ) : null}
        {!mobile && canEdit && !editing && (
          <ToolbarAction label="Edit plan" onClick={startEditing}>
            <Pencil size={14} aria-hidden="true" />
          </ToolbarAction>
        )}
        {!mobile && plan.workspace_path && onOpenFile && (
          <ToolbarAction label="Open file" tooltip={plan.workspace_path} onClick={() => onOpenFile(plan.workspace_path as string)}>
            <ExternalLink size={14} aria-hidden="true" />
          </ToolbarAction>
        )}
        {!mobile && (
          <ToolbarAction label={copied ? 'Copied' : 'Copy plan'} onClick={copy}>
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          </ToolbarAction>
        )}
        {!mobile && onClearPlan && (
          <ToolbarAction
            label="Clear plan…"
            tooltip={review ? 'The plan is awaiting review.' : 'Stops using this plan in the session; the file stays.'}
            onClick={() => setConfirmClear(true)}
            disabled={Boolean(review)}
          >
            <Unlink size={14} aria-hidden="true" />
          </ToolbarAction>
        )}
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
      </div>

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
            <Button type="button" variant="ghost" size="sm" onClick={() => moveEditor({ type: 'cancel' })} disabled={saving}>
              Cancel
            </Button>
            <Button type="button" variant="primary" size="sm" onClick={save} disabled={saving || !draft.trim()}>
              Save
            </Button>
          </div>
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
            <Button type="button" variant="ghost" size="sm" onClick={clearMobileSelection}>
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
              <MessageSquarePlus size={12} aria-hidden="true" />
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
          <div className="oa-review-column space-y-1.5">
            {comments.length > 0 && (!compactFooter || showComments) && (
              <CommentList
                comments={comments}
                onShow={(comment) => showComment(comment.quote)}
                onRemove={(comment) => changeDraft({ ...reviewDraft, comments: comments.filter((c) => c.id !== comment.id) })}
              />
            )}
            {mobile && onPostPlanComments && comments.length > 0 && (!compactFooter || showComments) && (
              <PlanCommentsSendRow count={unsentHere} disabled={decision.submitting} failed={post.outcome === 'failed'} onSend={postComments} />
            )}
            {compactFooter && comments.length > 0 && (
              <button
                type="button"
                aria-expanded={showComments}
                // Keep focus (and the keyboard) in the turns field.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => setShowComments((open) => !open)}
                className="inline-flex items-center gap-1 rounded-full bg-(--bg-key) px-3 py-0.5 text-meta text-(--color-text-2) pointer-coarse:min-h-9"
              >
                {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
                <ChevronRight
                  size={12}
                  aria-hidden="true"
                  className={cn('motion-safe:transition-transform duration-(--motion-fast)', showComments ? '-rotate-90' : 'rotate-90')}
                />
              </button>
            )}
            {mobile && decision.keepGoing && showKeepGoing && (
              <KeepGoingControl turnsOnly decision={decision} onTurnsFocusChange={setTurnsFocused} />
            )}
            {/* Its own line, so the actions keep to one row in a narrow dock. */}
            {(!compactFooter || turnsFocused) && (
              <p className="text-meta text-(--color-text-muted)">{footerHint}</p>
            )}
            {decision.error && (
              <p role="alert" className="text-meta text-(--color-error)">{decision.error}</p>
            )}
            <ReviewDeck className={cn('mt-0', mobile ? undefined : 'flex-wrap')}>
              {mobile ? (
                <KeepGoingToggle decision={decision} />
              ) : (
                <KeepGoingControl decision={decision} onTurnsFocusChange={setTurnsFocused} />
              )}
              <span className="min-w-0 flex-1" aria-hidden="true" />
              <Button
                type="button"
                variant="default"
                size="sm"
                className={cn('min-w-0', REVIEW_DECK_BUTTON_CLASS)}
                title={unsentHere > 0 ? 'Move your comments to the chat box, then send them from there' : 'Write what should change in the chat box'}
                disabled={decision.submitting || !onSendPlanComments}
                onClick={replyInChat}
              >
                <span className="truncate">{unsentHere > 0 ? `Reply in chat (${unsentHere})` : 'Reply in chat'}</span>
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                className={cn('shrink-0', REVIEW_DECK_BUTTON_CLASS)}
                // A phone's deck has no room for "and keep going (N turns)":
                // the toggle beside it says so, the name still does.
                aria-label={decision.approveLabel}
                title={approveHint ?? undefined}
                disabled={decision.submitting || approveHint !== null}
                onClick={approve}
              >
                {mobile ? 'Approve' : decision.approveLabel}
              </Button>
            </ReviewDeck>
          </div>
        </div>
      )}
    </div>
  )
}
