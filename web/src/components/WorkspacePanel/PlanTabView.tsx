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
 * The tab has no editor: the user edits the plan file in any editor, and the
 * server notices the change by content and tells the agent once.
 *
 * Beside Approve, "Approve and keep going" also starts a goal that runs the
 * plan turn after turn until a check confirms its Done when. Settings → Sessions
 * decides whether it starts ticked and the turn count it starts with; the
 * turns can be changed here for this plan. While it is on, Approve reads
 * "Approve and keep going (N turns)".
 *
 * Links and file-named code spans that point into the workspace open in the
 * dock as file tabs, an HTML attachment (a mockup) as its page. Images (SVG
 * diagrams) render inline through the media route.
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
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, ExternalLink, MoreHorizontal } from 'lucide-react'
import type { SessionPlan } from '@/api/types'
import { Button, buttonVariants } from '@/components/ui/button'
import { PHONE_BAR_BUTTON_CLASS } from '@/components/phone/PhoneNavBar'
import { Chip } from '@/components/ui/chip'
import { CopyButton } from '@/components/ui/copy-button'
import { IconButton } from '@/components/ui/icon-button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { ErrorDetails } from '@/components/ui/error-details'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { EmptyState } from '@/components/ui/empty-state'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsMobile } from '@/hooks/use-mobile'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { useKeyboardOpen } from '@/hooks/use-keyboard-open'
import { dismissKeyboard } from '@/hooks/use-mobile-viewport'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { planStatus, planStatusTone, planSubmitted } from '@/lib/plan'
import { workStatusLabel } from '@/lib/work'
import { cn } from '@/lib/utils'
import { isLiveGoal } from '@/lib/goal'
import { useSessionGoalQuery, useStartGoalMutation } from '@/queries/useSessionGoalQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { statCodingWorkspaceFile } from '@/api/client'
import { useToastStore } from '@/stores/useToastStore'
import { formatAgo, formatRelativeDate } from '@/utils/format'
import { documentRefCandidates, workspaceRelativePath } from '@/utils/file-refs'
import { MarkdownBlock } from '@/utils/markdown'
import { FileRefContext, type FileRefOpener } from '../FileRefLink'
import { PlanAnswerKeys } from '../PlanReview/PlanAnswerKeys'
import { PlanApproveButtons } from '../PlanReview/PlanApproveButtons'
import { PlanCommentsSendFailed, PlanCommentsSentLine, usePlanCommentsPost } from '../PlanReview/PlanCommentsSend'
import { PlanPhoneAnswers } from '../PlanReview/PlanPhoneAnswers'
import { PlanRevisionChanges } from '../PlanReview/PlanRevisionChanges'
import { closePlanChanges, showPlanChanges, usePlanChangesView } from '../PlanReview/plan-revisions'
import { PassageDock, PassageOverlay, passageDockOpen } from '../PlanReview/PassageComments'
import { CommentList, showPassage } from '../PlanReview/PlanComments'
import { REVIEW_DECK_BUTTON_CLASS, ReviewDeck } from '../PlanReview/ReviewPill'
import { readAppendixOpen, splitPlanAppendix, writeAppendixOpen } from '../PlanReview/plan-appendix'
import { COMMENT_HINT, findTextRange, type PlanComment } from '../PlanReview/plan-comments'
import type { PlanCommentsBlock, PlanCommentsHandoff } from '../PlanReview/plan-comments-block'
import { UNSENT_COMMENTS_HINT, usePlanCommentsInChat } from '../PlanReview/plan-comments-in-chat'
import { usePassageComments } from '../PlanReview/usePassageComments'
import { usePlanDecision } from '../PlanReview/usePlanDecision'
import { planReviewTarget } from '../PlanReview/plan-review-state'
import { usePhoneBarSlot, useStripSlot } from './phone-bar-slot'

/** The review's own band: a hairline over it, as there is no framed box to set it off. */
const REVIEW_BAND_MOBILE = 'shrink-0 border-t border-(--color-border-subtle) bg-(--bg-page) px-2 pt-2 pb-safe'
/** Desktop: the plan's own side padding (its body is ``px-4``), so the hint and the actions line up with its text. */
const REVIEW_BAND_DESKTOP = 'shrink-0 border-t border-(--color-border-subtle) bg-(--bg-page) px-4 pt-2 pb-3'

export { UNSENT_COMMENTS_HINT }

export interface PlanTabViewProps {
  plan: SessionPlan | null
  sessionId: string | null
  /** Open a workspace-relative path as a file tab. */
  onOpenFile?: (path: string) => void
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

/**
 * The workspace paths a plan link may mean, most likely first. A relative
 * link reads from the plan file's folder (as on GitHub), then from the
 * workspace root, where the agent usually writes it; an absolute one must be
 * inside the workspace.
 */
function planLinkCandidates(path: string, workspace: string | null, planFile: string | null): string[] {
  if (path.startsWith('/') || !workspace) {
    const rel = workspaceRelativePath(path, workspace)
    return rel ? [rel] : []
  }
  return documentRefCandidates(planFile ?? '', path, workspace)
}

/** The first of ``paths`` the server finds as a file; ``null`` when none exists. */
async function firstExistingFile(workspace: string, paths: readonly string[]): Promise<string | null> {
  for (const path of paths) {
    if (await statCodingWorkspaceFile(workspace, path).catch(() => null)) return path
  }
  return null
}

/**
 * How plan links open workspace files: as file tabs.
 * ``planFile`` is the plan's workspace-relative path, for links written from
 * its folder.
 */
export function planFileOpener(
  workspace: string | null,
  planFile: string | null,
  onOpenFile?: (path: string) => void,
): FileRefOpener | null {
  if (!onOpenFile) return null
  return {
    workspace: workspace ?? undefined,
    canOpen: (ref) => planLinkCandidates(ref.path, workspace, planFile).length > 0,
    open: (ref) => {
      const candidates = planLinkCandidates(ref.path, workspace, planFile)
      if (candidates.length === 1 || !workspace) {
        if (candidates[0]) onOpenFile(candidates[0])
        return
      }
      void firstExistingFile(workspace, candidates).then((rel) => {
        if (rel) onOpenFile(rel)
        else useToastStore.getState().push({ tone: 'info', title: 'File not found', description: `No file in this workspace matches ${ref.path}.` })
      })
    },
  }
}

export function PlanTabView({ plan, sessionId, onOpenFile, workspace = null, onSendPlanComments, onPostPlanComments }: PlanTabViewProps) {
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
  const reducedMotion = useReducedMotion() ?? false
  // Mobile reviews dock the Comment action and the composer in the footer,
  // where they sit on the soft keyboard; the footer compacts while it is up.
  const mobile = useIsMobile()
  // A phone's canvas page: the plan's ⋯ goes in the navigation bar, whose
  // subtitle carries the status, so the tab draws no toolbar row of its own.
  const barSlot = usePhoneBarSlot()
  // A covering canvas on a touch tablet: the same row, in the tab strip.
  const stripSlot = useStripSlot()
  const compact = mobile || stripSlot !== null
  const keyboardOpen = useKeyboardOpen()
  const rootRef = useRef<HTMLDivElement>(null)
  const fileOpener = useMemo(() => planFileOpener(workspace, plan?.workspace_path ?? null, onOpenFile), [workspace, plan?.workspace_path, onOpenFile])

  // Plan or Changes, kept per session so a transcript row can open a diff.
  const changesRange = usePlanChangesView((s) => (sessionId ? s.bySession[sessionId] : undefined))

  const post = usePlanCommentsPost(reviewId, onPostPlanComments)
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Switching to another tab unmounts this view; come back to the same place.
  const rememberScroll = useScrollMemory(sessionId ? `plan:${sessionId}:${plan?.path ?? ''}` : null, scrollRef)
  // Comments and overall feedback belong to one review; they survive the tab
  // unmounting, the transcript card edits the same draft, and a new review
  // starts empty.
  const passages = usePassageComments({ draftKey: reviewId, bodyRef, scrollRef })
  const { draft: reviewDraft, pending: pendingComment } = passages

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
  const [pendingPassage, setPendingPassage] = useState<PlanComment | null>(null)
  useEffect(() => {
    if (!pendingPassage || !appendixOpen) return
    const frame = requestAnimationFrame(() => {
      showPassage(bodyRef.current, scrollRef.current, pendingPassage, reducedMotion)
      setPendingPassage(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [pendingPassage, appendixOpen, reducedMotion])
  const showComment = (comment: PlanComment) => {
    const at = bodyRef.current && findTextRange(bodyRef.current, comment.quote, comment.match?.n)
    if (!appendixOpen && at && appendixRef.current?.contains(at.startContainer)) {
      toggleAppendix(true)
      setPendingPassage(comment)
      return
    }
    showPassage(bodyRef.current, scrollRef.current, comment, reducedMotion)
  }

  if (!plan) {
    return (
      <EmptyState
        title="No plan yet"
        body="Ask the agent for one."
      />
    )
  }

  const submitted = planSubmitted(plan)
  const status = planStatus(plan, submitted, { goal: goalData?.goal })
  const chipLabel = workStatusLabel(plan, submitted, { goal: goalData?.goal })
  const canDiff = Boolean(sessionId) && (plan.revision ?? 0) > 1
  const diffing = canDiff && changesRange !== undefined
  const setDiffing = (on: boolean) => {
    if (!sessionId) return
    if (on) showPlanChanges(sessionId)
    else closePlanChanges(sessionId)
  }
  const { comments, overall } = reviewDraft
  const unsentHere = comments.length + pendingComment.length
  // Approve waits for every comment to be sent: still here, or moved to the
  // chat composer and not sent yet.
  const approveHint = agentWorking
    ? 'The agent is working. Approve once it stops'
    : pendingComment.length
      ? 'Add or cancel your comment first'
      : comments.length || commentsInChat
        ? UNSENT_COMMENTS_HINT
        : null
  // Why Approve waits, else how to comment (selecting text is the only way
  // in). Each answer's own hint names its key. Desktop only: a phone's
  // answers say why Approve waits themselves.
  const footerHint = approveHint ?? decision.keepGoingTurnsProblem ?? COMMENT_HINT

  const addComment = () => {
    passages.add()
    post.reset()
  }

  // Reply in chat: every comment (a half-written one included) and any
  // feedback left from the former feedback box move to the chat composer,
  // and the draft here empties. With none, it only takes the user there.
  const replyInChat = () => {
    if (!onSendPlanComments) return
    const all = [...comments.map(({ quote, text }) => ({ quote, text })), ...pendingComment]
    const block = all.length > 0
      ? { path: plan.workspace_path ?? plan.path ?? null, revision: plan.revision ?? null, comments: all }
      : null
    passages.settle({ comments: [], overall: '' })
    onSendPlanComments({ block, text: overall })
  }

  // A phone's Send (PlanCommentsSend): the same comments as Reply in chat.
  const postComments = () => {
    const all = [...comments.map(({ quote, text }) => ({ quote, text })), ...pendingComment]
    const block = { path: plan.workspace_path ?? plan.path ?? null, revision: plan.revision ?? null, comments: all }
    void post.send(block, () => {
      passages.settle({ comments: [], overall })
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
      className="flex w-full min-w-0 items-center gap-2 rounded-control py-1 text-left text-xs pointer-coarse:min-h-9"
    >
      <ChevronRight
        size={12}
        aria-hidden="true"
        className={cn('size-3', 'shrink-0 text-(--color-text-muted) motion-safe:transition-transform duration-(--motion-fast) ease-(--ease-out)', appendixOpen && 'rotate-90')}
      />
      <span className="shrink-0 font-semibold text-(--color-text)">{parts.title}</span>
      {parts.sections.length > 0 && (
        <span className="min-w-0 truncate text-(--color-text-muted)">
          {parts.sections.length} {parts.sections.length === 1 ? 'section' : 'sections'}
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
        <TooltipContent side="bottom">{parts.sections.join(', ')}</TooltipContent>
      </Tooltip>
    ) : (
      appendixButton
    )

  // Phones: one More menu, so Run as goal and the actions all fit. On a
  // phone's canvas page it sits in the navigation bar, beside the "+".
  const moreMenu = compact ? (
    <Dropdown
      trigger={<MoreHorizontal size={barSlot ? 20 : 16} aria-hidden="true" />}
      aria-label="More plan actions"
      align="end"
      // Drawn as the icon button it stands among, not as a select.
      bare
      className={barSlot
        ? cn(PHONE_BAR_BUTTON_CLASS, '[&>svg]:hidden')
        : cn(buttonVariants({ variant: 'quiet', size: 'icon' }), 'pointer-coarse:size-9 [&>svg]:hidden')}
      panelClassName="w-48"
    >
      {[
        review && unsentHere > 0 && onSendPlanComments && (
          <DropdownItem key="reply" disabled={decision.submitting} onSelect={replyInChat}>{`Reply in chat (${unsentHere})`}</DropdownItem>
        ),
        canRunAsGoal && (
          <DropdownItem key="goal" disabled={startGoal.isPending} onSelect={runAsGoal}>Run as goal</DropdownItem>
        ),
        canDiff && (
          <DropdownItem key="changes" onSelect={() => setDiffing(!diffing)}>{diffing ? 'Show plan' : 'Show changes'}</DropdownItem>
        ),
        plan.workspace_path && onOpenFile && (
          <DropdownItem key="open" onSelect={() => onOpenFile(plan.workspace_path as string)}>Open file</DropdownItem>
        ),
        <DropdownItem key="copy" onSelect={copy}>{copied ? 'Copied' : 'Copy plan'}</DropdownItem>,
      ].filter(Boolean)}
    </Dropdown>
  ) : null

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      {barSlot && moreMenu && createPortal(moreMenu, barSlot)}
      {!barSlot && (
      <CanvasToolbar into={stripSlot} className="pr-2">
        {/* The tab says Plan, and the answers below say it waits for you. */}
        {!review && <Chip tone={planStatusTone(status)}>{chipLabel}</Chip>}
        <span className="min-w-0 truncate text-xs text-(--color-text-muted)" title={`Updated ${formatRelativeDate(plan.updated_at)}`}>
          {/* The strip's room is the tabs': the revision alone there. */}
          {[plan.revision !== undefined && `Revision ${plan.revision}`, !stripSlot && formatAgo(plan.updated_at)].filter(Boolean).join(', ')}
        </span>
        {canDiff && !compact && (
          <SegmentedControl
            label="Show"
            size="sm"
            value={diffing ? 'changes' : 'plan'}
            onChange={(v) => setDiffing(v === 'changes')}
            options={[{ value: 'plan', label: 'Plan' }, { value: 'changes', label: 'Changes' }]}
          />
        )}
        <span className="min-w-0 flex-1" aria-hidden="true" />
        {canRunAsGoal && !compact && (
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
        {!compact && plan.workspace_path && onOpenFile && (
          <IconButton label="Open file" onClick={() => onOpenFile(plan.workspace_path as string)}>
            <ExternalLink aria-hidden="true" />
          </IconButton>
        )}
        {!compact && <CopyButton label="Copy plan" size="toolbar" text={content} />}
      </CanvasToolbar>
      )}

      {diffing && sessionId && plan.revision !== undefined ? (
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
          <div ref={bodyRef} data-plan-document="" className="oa-reading relative mx-auto max-w-reading px-4 py-3">
            <FileRefContext.Provider value={fileOpener}>
              <MarkdownBlock content={parts.body} sessionId={sessionId ?? undefined} />
              {parts.appendix !== null && (
                <div className="oa-reading-measure mt-6 border-t border-(--color-border-subtle) pt-2 text-sm">
                  {appendixToggle}
                  <section id={appendixId} ref={appendixRef} hidden={!appendixOpen} aria-label={parts.title} className="pt-1">
                    <MarkdownBlock content={parts.appendix} sessionId={sessionId ?? undefined} />
                  </section>
                </div>
              )}
            </FileRefContext.Provider>
            {review && <PassageOverlay comments={passages} onAdd={addComment} />}
          </div>
        </div>
      )}

      {mobile && post.outcome === 'sent' && <PlanCommentsSentLine />}
      {review && <PassageDock comments={passages} onAdd={addComment} />}
      {review && !passageDockOpen(passages) && (
        // What waits on the review sits above the actions (comments, the
        // turns, a hint). Feedback is written in the chat composer, so there
        // is no box here: Reply in chat takes the comments there. On a phone
        // the deck keeps to one row that fits a 320pt screen. The band runs
        // the dock's width; its content keeps the plan's column
        // (``oa-review-column``, index.css), so a wide or maximized dock does
        // not stretch it across the screen.
        <div data-plan-review-footer="" className={mobile ? REVIEW_BAND_MOBILE : REVIEW_BAND_DESKTOP}>
          <PlanAnswerKeys decision={decision} blocked={approveHint !== null} within={rootRef} />
          <div className="oa-review-column @container space-y-2">
            {comments.length > 0 && (!compactFooter || showComments) && (
              <CommentList
                comments={comments}
                onShow={showComment}
                onRemove={(comment) => passages.remove(comment.id)}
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
                className="inline-flex items-center gap-1 rounded-full bg-(--bg-key) px-3 py-0.5 text-meta text-(--color-text-muted) pointer-coarse:min-h-9"
              >
                {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
                <ChevronRight
                  size={12}
                  aria-hidden="true"
                  className={cn('size-3', 'motion-safe:transition-transform duration-(--motion-fast) ease-(--ease-out)', showComments ? '-rotate-90' : 'rotate-90')}
                />
              </button>
            )}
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
              // One row: the hint, then Reply in chat, Approve, Approve and
              // keep going (its turns behind its ⌄). A hint too long for a
              // narrow dock takes a line above them.
              <ReviewDeck className="mt-0 flex-wrap justify-end">
                <p className="mr-auto text-meta text-(--color-text-muted)">{footerHint}</p>
                <span className="flex min-w-0 items-center justify-end gap-1">
                  <Button
                    type="button"
                    variant="quiet"
                    className={cn('min-w-0', REVIEW_DECK_BUTTON_CLASS)}
                    title={unsentHere > 0 ? 'Move your comments to the message box, then send them from there' : 'Write what should change in the message box'}
                    disabled={decision.submitting || !onSendPlanComments}
                    onClick={replyInChat}
                  >
                    <span className="truncate">{unsentHere > 0 ? `Reply in chat (${unsentHere})` : 'Reply in chat'}</span>
                  </Button>
                  <PlanApproveButtons decision={decision} blocked={approveHint !== null} buttonClassName={REVIEW_DECK_BUTTON_CLASS} />
                </span>
              </ReviewDeck>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
