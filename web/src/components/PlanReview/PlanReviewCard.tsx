/**
 * The plan review card, rendered inline in the transcript for a ``plan`` call
 * with ``submit: true``.
 *
 * It marks where the agent submitted the plan, says where that revision
 * stands now, and opens the plan. It never decides: Approve and Reply in
 * chat live in the Plan tab (and the composer's strip), and the decision
 * itself shows as the user's next message (an approval chip, or the
 * comments card).
 *
 * A submission's result is ``plan::decision::submitted_text`` ("Submitted
 * plan revision N…"); where it stands comes from the plan
 * (``SessionPlan.review``, ``approved_revision``). Transcripts from when a
 * review held the call open keep their decision in the result, which the
 * card still reads (``planReviewFromResult``): ``plan::review_result_text``
 * of those versions, the question closing texts in ``queries/questions.rs``,
 * and the agent loop's ``SUBMIT_DEFERRED`` / ``SUBMIT_MERGED`` and
 * ``tools::plan::UNATTENDED_SUBMIT``.
 *
 * One thin frame and nothing bordered inside; no icon before the title.
 */
import type { SessionPlan } from '@/api/types'
import { Button } from '@/components/ui/button'
import { TRANSCRIPT_CARD } from '@/components/ui/panel-tokens'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { planReviewLabel } from '@/lib/status'
import { cn } from '@/lib/utils'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { submittedPlanRevision } from '@/utils/tool-names'
import { parsePlanReview } from './plan-comments'
import { planShownPlace, usePlanSurface } from './plan-surface'
import { PlanRevisionDelta } from './PlanRevisionDelta'

/** Mirrors ``PLACEHOLDER_RESULT``: a submission's stored result while its review waits. */
const PLACEHOLDER_PREFIX = 'Waiting for the user to answer'
const EDITED_PREFIX = 'The user edited the plan during review'
/** What a call that also wrote the plan reports before its decision (``decision::call_result``). */
const SAVED_LINE = /^(?:Plan saved as revision|Started a new plan as revision|Plan unchanged)[^\n]*\n/
/** ``decision::close_text`` when the user's comments sent the revision back. */
const SENT_BACK = /^Not approved: the user sent comments on plan revision (\d+)/
/** Comments shown on the card; the rest are counted. */
const SHOWN_COMMENTS = 3

export type PlanReviewState =
  | { kind: 'submitting' }
  | { kind: 'waiting' }
  /** Submitted; the agent is at work on the user's reply. */
  | { kind: 'submitted' }
  /** The plan changed past the submitted revision. */
  | { kind: 'revised' }
  | { kind: 'approved' }
  | { kind: 'changes'; feedback: string | null }
  | { kind: 'closed'; reason: string | null }
  | { kind: 'not_submitted' }
  | { kind: 'merged' }
  | { kind: 'failed'; message: string | null }

const CLOSED_PREFIXES: readonly (readonly [string, PlanReviewState])[] = [
  // ``decision::close_text``: a message instead of a decision, or Stop.
  ['Not approved: the user wrote a message instead', { kind: 'closed', reason: 'superseded' }],
  ['Not approved: the user stopped the review', { kind: 'closed', reason: 'dismissed' }],
  ['Superseded', { kind: 'closed', reason: 'superseded' }],
  ['Question(s) being dismissed', { kind: 'closed', reason: 'dismissed' }],
  ['This question is no longer relevant', { kind: 'closed', reason: 'expired' }],
  ['Not submitted for review: a scheduled task', { kind: 'failed', message: 'an automation started this turn' }],
  ['Not submitted:', { kind: 'not_submitted' }],
  // ``Merged into your later plan submission in this response.``
  ['Merged into your', { kind: 'merged' }],
  ['The plan could not be submitted', { kind: 'failed', message: null }],
  ['Tool execution was interrupted', { kind: 'failed', message: null }],
]

const CLOSED_LABEL: Record<string, string> = {
  superseded: 'Superseded by your next message',
  dismissed: 'Dismissed',
  expired: 'No longer relevant',
  resolved_elsewhere: 'Already resolved from another window or device',
}

/** The review outcome a persisted plan submission result records. */
export function planReviewFromResult(result: string): PlanReviewState {
  let text = result.trim()
  if (text.startsWith(EDITED_PREFIX)) {
    // The user's edited plan comes first; the decision follows it.
    const end = text.lastIndexOf('</plan>')
    text = end >= 0 ? text.slice(end + '</plan>'.length).trim() : ''
  }
  if (text.startsWith('The user approved')) return { kind: 'approved' }
  const feedback = text.match(/^The user requested changes to plan revision \d+:\n\n([\s\S]*?)\n\n(?:You are still in Plan mode\.\s*)?Address every point/)
  if (feedback) return { kind: 'changes', feedback: feedback[1]?.trim() || null }
  if (text.startsWith('The user requested changes')) return { kind: 'changes', feedback: null }
  if (text.startsWith('Error:')) return { kind: 'failed', message: text.slice('Error:'.length).trim() || null }
  return CLOSED_PREFIXES.find(([prefix]) => text.startsWith(prefix))?.[1] ?? { kind: 'closed', reason: null }
}

/**
 * Where submitted ``revision`` stands, read from the plan now. A plan still
 * loading (``undefined``) says nothing yet, so it reads as submitted; only a
 * session with no plan (``null``) reads as closed.
 */
export function submittedState(revision: number, plan: SessionPlan | null | undefined, agentWorking: boolean): PlanReviewState {
  if (plan === undefined) return { kind: 'submitted' }
  if (!plan) return { kind: 'closed', reason: null }
  if (plan.approved_revision === revision) return { kind: 'approved' }
  if (plan.review?.state === 'changes_requested' && plan.review.revision === revision) return { kind: 'changes', feedback: null }
  if (plan.review?.state === 'in_review' && plan.review.revision === revision) return agentWorking ? { kind: 'submitted' } : { kind: 'waiting' }
  if (plan.revision !== undefined && plan.revision > revision) return { kind: 'revised' }
  return { kind: 'submitted' }
}

export function planReviewState({
  result,
  done,
  plan,
  agentWorking,
}: {
  result: string | undefined
  done: boolean | undefined
  plan: SessionPlan | null | undefined
  agentWorking: boolean
}): PlanReviewState {
  const text = (result ?? '').trim().replace(SAVED_LINE, '')
  if (!text) return done ? { kind: 'waiting' } : { kind: 'submitting' }
  const submitted = submittedPlanRevision(text)
  if (submitted !== null) return submittedState(submitted, plan, agentWorking)
  // Sent back with comments: where it stands now is the plan's to say.
  const sentBack = text.match(SENT_BACK)
  if (sentBack) return submittedState(Number(sentBack[1]), plan, agentWorking)
  // The placeholder names no revision: the plan's review does, whatever its
  // state (comments may have been sent since). None, once the plan loaded:
  // an older version's review closed and left the placeholder in the row.
  if (text.startsWith(PLACEHOLDER_PREFIX)) {
    if (plan === undefined) return { kind: 'submitted' }
    const reviewed = plan?.review?.revision ?? null
    return reviewed !== null ? submittedState(reviewed, plan, agentWorking) : { kind: 'closed', reason: null }
  }
  return planReviewFromResult(text)
}

function stateLabel(state: PlanReviewState, revision: number | null): string {
  switch (state.kind) {
    case 'submitting':
      return 'Submitting plan…'
    case 'waiting':
      return planReviewLabel(revision)
    case 'submitted':
      return 'Submitted for review'
    case 'revised':
      return 'Revised since'
    case 'approved':
      return 'Approved'
    case 'changes':
      return 'Changes requested'
    case 'closed':
      return (state.reason && CLOSED_LABEL[state.reason]) ?? 'Closed without a review'
    case 'not_submitted':
      return 'Not submitted · the agent asked a question first'
    case 'merged':
      return 'Merged into the other plan review'
    case 'failed':
      return state.message ? `Not submitted · ${state.message}` : 'Not submitted'
  }
}

/** The requested changes: each comment under its passage, then the rest. */
function ReviewFeedback({ feedback }: { feedback: string }) {
  const { comments, overall } = parsePlanReview(feedback)
  const shown = comments.slice(0, SHOWN_COMMENTS)
  const hidden = comments.length - shown.length
  return (
    <div className="flex flex-col gap-1.5">
      {shown.map((comment, index) => (
        <div key={index} className="flex min-w-0 flex-col gap-0.5">
          {comment.quote && (
            <span className="truncate text-xs leading-relaxed text-(--color-text-muted)">
              {comment.quote.replace(/\s+/g, ' ')}
            </span>
          )}
          {comment.text && (
            <span className="line-clamp-2 text-xs leading-relaxed break-words whitespace-pre-line text-(--color-text)">
              {comment.text}
            </span>
          )}
        </div>
      ))}
      {hidden > 0 && (
        <span className="text-meta text-(--color-text-muted)">
          +{hidden} more {hidden === 1 ? 'comment' : 'comments'}
        </span>
      )}
      {overall && (
        <span className="line-clamp-3 text-xs leading-relaxed break-words whitespace-pre-line text-(--color-text)">{overall}</span>
      )}
    </div>
  )
}

function commentCount(state: PlanReviewState): number {
  return state.kind === 'changes' && state.feedback ? parsePlanReview(state.feedback).comments.length : 0
}

function parseSummary(args: string | undefined): string | null {
  if (!args) return null
  try {
    const summary = (JSON.parse(args) as { summary?: unknown })?.summary
    return typeof summary === 'string' && summary.trim() ? summary.trim() : null
  } catch {
    return null
  }
}

function revisionIn(text: string | undefined): number | null {
  const match = text?.match(/revision (\d+)/)
  return match ? Number(match[1]) : null
}

export function PlanReviewCard({
  args,
  result,
  done,
}: {
  toolCallId?: string
  args?: string
  result?: string
  done?: boolean
}) {
  const sessionId = useAgentStore((s) => s.sessionId)
  const agentWorking = useAgentStore((s) => isRunLive(s.sessionRun))
  const { data } = useSessionPlanQuery(sessionId)
  const shownElsewhere = usePlanSurface((s) => planShownPlace(s) !== 'none')

  const state = planReviewState({ result, done, plan: data?.plan, agentWorking })
  // A waiting submission's placeholder names no revision; the plan in review does.
  const revision = revisionIn(result) ?? (state.kind === 'waiting' || state.kind === 'submitted' ? data?.plan?.review?.revision ?? null : null)
  const summary = parseSummary(args)
  const comments = commentCount(state)
  const canOpen = state.kind !== 'submitting' && state.kind !== 'not_submitted' && state.kind !== 'merged' && state.kind !== 'failed'
  const plan = data?.plan
  // How much this revision changed since the last one reviewed, opening that diff.
  const delta = (dot: boolean) => canOpen && sessionId && plan?.revision !== undefined && revision !== null && (
    <PlanRevisionDelta sessionId={sessionId} plan={{ ...plan, revision: plan.revision }} revision={revision} dot={dot} />
  )

  const title = (
    <div className="flex items-center gap-1.5 text-xs text-(--color-text-muted)">
      Plan review
      {revision !== null && <span className="font-mono tabular-nums">rev {revision}</span>}
      {delta(true)}
    </div>
  )
  const openPlan = canOpen && (
    <Button type="button" variant="quiet" size="xs" className="shrink-0" onClick={() => dispatchAppEvent(APP_EVENTS.openPlan)}>
      Open plan
    </Button>
  )

  if (state.kind === 'waiting') {
    // The decision is in the Plan tab, so the thread keeps one line: where
    // the plan came in, in the same words. Its link shows only while neither
    // the tab nor the composer's strip is on screen.
    return (
      <div data-question-waiting="" className={cn('tool-row-enter my-2', TRANSCRIPT_CARD)}>
        <div className="flex min-h-9 items-center gap-3 py-1 pr-1.5 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs text-(--accent-orange-text)">{stateLabel(state, revision)}</span>
          {delta(false)}
          {!shownElsewhere && openPlan}
        </div>
      </div>
    )
  }

  return (
    <div className={cn('tool-row-enter my-2', TRANSCRIPT_CARD)}>
      <div className="px-3 pt-2 pb-1">{title}</div>
      <div className="flex items-start gap-3 px-3 pb-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className={cn('text-xs leading-relaxed', state.kind === 'approved' ? 'text-(--accent-green-text)' : 'text-(--color-text-muted)')}>
            {stateLabel(state, revision)}
            {comments > 0 && ` · ${comments} ${comments === 1 ? 'comment' : 'comments'}`}
          </span>
          {state.kind === 'changes' && state.feedback && <ReviewFeedback feedback={state.feedback} />}
          {summary && <span className="text-xs leading-relaxed break-words text-(--color-text-muted)">{summary}</span>}
        </div>
        {openPlan}
      </div>
    </div>
  )
}
