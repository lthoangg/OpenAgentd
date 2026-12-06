/**
 * ResultTabView — a plan chat's Result tab (design/redesign.md → Result tab;
 * the dock drawer on phones): how the goal's check came out, or what the
 * goal does right now; each line of the objective (the approved plan's Done
 * when), the evidence the agent claimed (its latest ``update_goal`` call),
 * what changed (files, tasks), the plan it runs, how far the goal has got
 * against its limits, what the last check found or why it paused, and Pause,
 * Resume and Clear. It opens by itself when a check ends (``useSessionWork``).
 *
 * "Now" reads the session as well as the goal: a running turn, an open
 * question, Plan mode, queued messages and working subagents all decide
 * what the goal does next, so the tab names whichever applies.
 *
 * Colour carries the status only: blue while it works and once achieved,
 * orange while it waits on the user, red when blocked, neutral when paused.
 */
import { failureToast } from '@/lib/failure-toast'
import { Target } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import type { SessionGoal, SessionPlan, TodoItem } from '@/api/types'
import { InlineCodeText } from '@/components/InlineCodeText'
import { Button } from '@/components/ui/button'
import { Chip, type ChipTone } from '@/components/ui/chip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import {
  formatGoalDuration,
  formatGoalTokens,
  goalNow,
  goalTurnNumber,
  evidenceItems,
  isLiveGoal,
  parseGoalClaim,
  pauseReasonText,
  UPDATE_GOAL_TOOL,
  type GoalAction,
  type GoalNow,
  type GoalSessionState,
  type GoalTone,
} from '@/lib/goal'
import { nextTask, planStatus, type PlanStatus } from '@/lib/plan'
import { workStatusLabel } from '@/lib/work'
import { cn } from '@/lib/utils'
import { formatDurationWords, formatRelativeDate } from '@/utils/format'
import { useGoalActionMutation, useSessionGoalQuery } from '@/queries/useSessionGoalQuery'
import { useGoalSessionState } from '@/hooks/useGoalSessionState'
import { useAgentStore } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { useSimpleDetail } from '@/stores/useDisplayPrefsStore'
import { useToastStore } from '@/stores/useToastStore'
import { planTitle } from '../ActivePlanSection'
import { DockLoadError } from './DockLoadError'
import { DockLinesSkeleton } from './DockSkeleton'

const NOW_CLASS: Record<GoalTone, string> = {
  active: 'bg-(--bg-key) text-(--color-text)',
  achieved: 'bg-(--color-success-subtle) text-(--accent-green-text)',
  wait: 'border-(--accent-orange)/40 bg-(--accent-orange-soft) text-(--accent-orange-text)',
  paused: 'border-(--color-border) bg-(--bg-card) text-(--color-text-2)',
  blocked: 'border-(--color-error)/30 bg-(--color-error-subtle) text-(--color-error)',
}

const NO_GOAL_BODY = 'Approve a plan with Keep going until done and the agent works through it turn after turn until a check confirms its Done when. The result shows here.'
/** Files named in What changed before the rest fold into "+N more". */
const SHOWN_FILES = 3

const PLAN_PILL_CLASS: Partial<Record<PlanStatus, string>> = {
  approved: 'bg-(--accent-green-soft) text-(--accent-green-text)',
  done: 'bg-(--accent-green-soft) text-(--accent-green-text)',
  review: 'bg-(--accent-orange-soft) text-(--accent-orange-text)',
}

function NowLine({ now }: { now: GoalNow }) {
  return (
    <div role="status" data-goal-now={now.tone} className={cn('rounded-sm border px-3 py-2.5', NOW_CLASS[now.tone])}>
      <div className="min-w-0">
        <p className="text-sm font-medium leading-snug">{now.text}</p>
        {now.note && <p className="mt-0.5 text-xs leading-relaxed text-(--color-text-2)">{now.note}</p>}
      </div>
    </div>
  )
}

function StatRow({ label, value, fraction, words = false }: {
  label: string
  value: string
  fraction?: number
  /** The value is a phrase ("7 of 50", "18 minutes"), set in the UI font. */
  words?: boolean
}) {
  return (
    <div data-goal-stat="" className="grid grid-cols-[3.5rem_1fr_auto] items-center gap-2">
      <span className="text-(--color-text-muted)">{label}</span>
      {fraction === undefined ? <span /> : (
        <span className="h-1.5 overflow-hidden rounded-full bg-(--bg-key)" aria-hidden="true">
          <span className="block h-full rounded-full bg-(--color-text-2)" style={{ width: `${Math.min(100, Math.max(2, fraction * 100))}%` }} />
        </span>
      )}
      <span className={cn('text-meta tabular-nums text-(--color-text-2)', !words && 'font-mono')}>{value}</span>
    </div>
  )
}

/** How the goal stands, as the Result tab's chip: whether the check has had its say. */
function outcomeOf(goal: SessionGoal): { label: string; tone: ChipTone; checked: boolean } {
  if (goal.status === 'achieved') return { label: 'Met', tone: 'success', checked: true }
  if (goal.status === 'paused' && goal.pause_reason === 'blocked') return { label: 'Blocked', tone: 'error', checked: false }
  if (goal.rejected_claims > 0) return { label: 'Not yet', tone: 'warning', checked: true }
  if (goal.status === 'paused') return { label: 'Paused', tone: 'neutral', checked: false }
  return { label: 'Working', tone: 'neutral', checked: false }
}

/** The evidence of the agent's latest goal claim in the chat, if any. */
function useClaimEvidence(): string[] {
  const block = useAgentStore((s) => {
    const stream = s.leadName ? s.agentStreams[s.leadName] : undefined
    if (!stream) return null
    const all = [...stream.blocks, ...stream.currentBlocks]
    for (let i = all.length - 1; i >= 0; i--) if (all[i].type === 'tool' && all[i].toolName === UPDATE_GOAL_TOOL) return all[i]
    return null
  })
  return useMemo(() => {
    if (!block) return []
    const claim = parseGoalClaim(block.toolArgs, block.toolResult, Boolean(block.toolDone))
    return 'evidence' in claim ? claim.evidence : []
  }, [block])
}

/** Why it paused, what the check said, or why the last claim was not accepted. */
function goalNote(goal: SessionGoal): { title: string; text: string; detail: string | null } | null {
  if (goal.status === 'paused') return { title: 'Why it paused', text: pauseReasonText(goal), detail: goal.detail }
  if (goal.status === 'achieved') return { title: 'Check', text: goal.detail ?? 'The check confirmed the goal is met.', detail: null }
  if (goal.rejected_claims > 0 && goal.detail) return { title: 'Last check', text: `Not yet: ${goal.detail}`, detail: null }
  return null
}

/** The plan the goal runs, as one line: title and status, with a link to the Plan tab. */
function GoalPlanSection({ plan, status, label, onOpenPlan }: {
  plan: SessionPlan
  status: PlanStatus
  label: string
  onOpenPlan?: () => void
}) {
  const title = planTitle(plan.content) ?? 'Plan'
  return (
    <section aria-label="Plan" className="flex flex-col gap-1.5" data-goal-plan={status}>
      <h3 className="label-caps text-(--color-text-muted)">Plan</h3>
      <div className="flex items-center gap-2 rounded-sm border border-(--color-border-subtle) bg-(--bg-card) px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-(--color-text)" title={title}>{title}</span>
        <span className={cn('shrink-0 rounded-full px-2 py-px text-meta font-medium', PLAN_PILL_CLASS[status] ?? 'bg-(--bg-key) text-(--color-text-2)')}>
          {label}
        </span>
        {onOpenPlan && (
          <Button type="button" size="xs" variant="ghost" onClick={onOpenPlan}>
            Open plan
          </Button>
        )}
      </div>
    </section>
  )
}

/** The plan section's inputs: the plan and its task board, and how to open it. */
export interface GoalPlanContext {
  plan: SessionPlan
  todos: TodoItem[]
  /** Whether the plan's review is open. */
  reviewing: boolean
  onOpenPlan?: () => void
}

/** The tab body for one goal, given what the session is doing. */
export function GoalStatusPanel({ goal, session, busy, onAction, plan, evidence = [], changedFiles, onOpenFile }: {
  goal: SessionGoal
  session: GoalSessionState
  busy: boolean
  onAction: (action: GoalAction) => void
  /** The session plan, shown under the objective. */
  plan?: GoalPlanContext | null
  /** What the agent's latest claim gave as evidence. */
  evidence?: string[]
  /** The workspace's changed files, when known. */
  changedFiles?: readonly string[]
  onOpenFile?: (path: string) => void
}) {
  const baseNow = goalNow(goal, session)
  const next = plan ? nextTask(plan.todos) : null
  // While the goal works with nothing else to say, the Now line names the
  // task its turns point at, as the turn reminders do.
  const now = baseNow && baseNow.tone === 'active' && !baseNow.note && next
    ? { ...baseNow, note: `Next task: ${next.content}` }
    : baseNow
  // Simple detail says the numbers in words and drops the token count, which
  // nothing limits; Full shows all three, as numbers.
  const simple = useSimpleDetail()
  const of = simple ? ' of ' : ' / '
  const turns = goalTurnNumber(goal, session.running)
  const note = goalNote(goal)
  const outcome = outcomeOf(goal)
  const met = goal.status === 'achieved'
  const lines = evidenceItems(goal.objective)
  const title = (plan && planTitle(plan.plan.content)) ?? null
  const todos = plan?.todos ?? []
  const done = todos.filter((t) => t.status === 'completed').length
  const files = changedFiles ?? []
  return (
    <div className="flex flex-col gap-4 text-xs" data-goal-panel={goal.status}>
      {/* While it simply works, the Now line says so; the chip is for how a check came out or why it stopped. */}
      {outcome.label !== 'Working' && (
        <section aria-label="Outcome" className="flex items-center gap-2" data-result-outcome={outcome.label}>
          <Chip tone={outcome.tone}>{outcome.label}</Chip>
          {outcome.checked && (
            <span className="text-meta text-(--color-text-muted)">Checked by a second pass, {formatRelativeDate(goal.updated_at)}</span>
          )}
        </section>
      )}
      {title && <h3 className="text-base font-semibold text-(--color-text)">{title}</h3>}
      {now && <NowLine now={now} />}
      <section aria-label="Done when" className="flex flex-col gap-1.5">
        <h3 className="label-caps text-(--color-text-muted)">Done when</h3>
        <ul className="flex flex-col gap-1 leading-relaxed text-(--color-text) selectable-text">
          {lines.map((line, i) => (
            <li key={i} data-met={met ? '' : undefined} className="flex gap-2">
              <span aria-hidden="true" className={cn('w-3 shrink-0', met ? 'text-(--accent-green-text)' : 'text-(--color-text-subtle)')}>{met ? '✓' : '·'}</span>
              <span className="min-w-0 break-words"><InlineCodeText text={line} /></span>
            </li>
          ))}
        </ul>
      </section>
      {evidence.length > 0 && (
        <section aria-label="Evidence" className="flex flex-col gap-1.5">
          <h3 className="label-caps text-(--color-text-muted)">Evidence</h3>
          <ul className="list-disc space-y-0.5 pl-5 leading-relaxed text-(--color-text-2) marker:text-(--color-text-subtle) selectable-text">
            {evidence.map((item, i) => <li key={i} className="break-words"><InlineCodeText text={item} /></li>)}
          </ul>
        </section>
      )}
      {(files.length > 0 || todos.length > 0) && (
        <section aria-label="What changed" className="flex flex-col gap-1.5">
          <h3 className="label-caps text-(--color-text-muted)">What changed</h3>
          <p className="text-(--color-text-2)">
            {[files.length > 0 && `${files.length} ${files.length === 1 ? 'file' : 'files'}`, todos.length > 0 && `${done} of ${todos.length} tasks`].filter(Boolean).join(' · ')}
          </p>
          {files.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {files.slice(0, SHOWN_FILES).map((path) => (
                <Button key={path} type="button" size="xs" variant="subtle" className="font-mono" disabled={!onOpenFile} onClick={() => onOpenFile?.(path)}>
                  {path}
                </Button>
              ))}
              {files.length > SHOWN_FILES && <span className="text-meta text-(--color-text-muted)">+{files.length - SHOWN_FILES} more</span>}
            </div>
          )}
        </section>
      )}
      {plan && (
        <GoalPlanSection
          plan={plan.plan}
          status={planStatus(plan.plan, plan.reviewing, { todos: plan.todos, goal })}
          label={workStatusLabel(plan.plan, plan.reviewing, { todos: plan.todos, goal })}
          onOpenPlan={plan.onOpenPlan}
        />
      )}
      <div className="flex flex-col gap-1.5">
        <StatRow label="Turns" value={`${turns}${of}${goal.max_turns}`} fraction={turns / goal.max_turns} words={simple} />
        {!simple && <StatRow label="Tokens" value={formatGoalTokens(goal.tokens_used)} words={simple} />}
        <StatRow label="Time" value={simple ? formatDurationWords(goal.active_seconds * 1000) : formatGoalDuration(goal.active_seconds)} words={simple} />
      </div>
      {note && (
        <section aria-label={note.title} className="border-t border-(--color-border-subtle) pt-3 leading-relaxed text-(--color-text-2)">
          <h3 className="mb-0.5 text-meta font-medium text-(--color-text-muted)">{note.title}</h3>
          <p className="break-words selectable-text"><InlineCodeText text={note.text} /></p>
          {note.detail && <p className="mt-1 whitespace-pre-wrap break-words text-(--color-text) selectable-text"><InlineCodeText text={note.detail} /></p>}
        </section>
      )}
      {isLiveGoal(goal) && (
        <div className="flex flex-wrap gap-2">
          {goal.status === 'active' ? (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => onAction('pause')} title="Let the current turn finish, then start no new one">
              Pause
            </Button>
          ) : (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => onAction('resume')}>
              Resume
            </Button>
          )}
          <Button size="sm" variant="danger-subtle" disabled={busy} onClick={() => onAction('clear')}>
            Clear goal
          </Button>
        </div>
      )}
    </div>
  )
}

export interface ResultTabViewProps {
  sessionId: string | null
  /** The session plan; its section sits under the objective. */
  plan?: SessionPlan | null
  todos?: TodoItem[]
  /** Open the plan in the Plan tab. */
  onOpenPlan?: () => void
  /** The workspace's changed files, for What changed. */
  changedFiles?: readonly string[]
  onOpenFile?: (path: string) => void
}

export function ResultTabView({ sessionId, plan = null, todos = [], onOpenPlan, changedFiles, onOpenFile }: ResultTabViewProps) {
  const scrollRef = useScrollMemory(sessionId ? `goal:${sessionId}` : null)
  const { data, isLoading, isError, isFetching, refetch } = useSessionGoalQuery(sessionId)
  const goal = data?.goal && data.goal.status !== 'cleared' ? data.goal : null
  const session = useGoalSessionState(sessionId, goal)
  const reviewing = useAgentStore((s) => openQuestion(s)?.kind === 'plan_review')
  const mutation = useGoalActionMutation()
  const evidence = useClaimEvidence()
  const pushToast = useToastStore((s) => s.push)
  const [confirmingClear, setConfirmingClear] = useState(false)

  const runAction = (action: GoalAction) => {
    if (!sessionId) return
    mutation.mutate({ sessionId, action }, {
      onError: (err) => pushToast(failureToast(`Couldn't ${action} the goal`, err)),
    })
  }
  // Clearing ends the goal for good, so the button only asks first.
  const onAction = (action: GoalAction) => {
    if (action === 'clear') setConfirmingClear(true)
    else runAction(action)
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-goal-tab>
      <div className="flex h-(--spacing-toolbar) shrink-0 items-center gap-2 border-b border-(--color-border-subtle) pl-3 pr-1.5">
        <span className="text-xs font-medium text-(--color-text)">Result</span>
        <span className="truncate text-meta text-(--color-text-subtle)">How the plan's goal came out</span>
      </div>
      {sessionId && !data && isError ? (
        <DockLoadError message="Couldn't load the goal." onRetry={() => void refetch()} retrying={isFetching} />
      ) : !sessionId || (!goal && !isLoading) ? (
        <EmptyState icon={Target} title="No result yet" body={NO_GOAL_BODY} />
      ) : !goal ? (
        <DockLinesSkeleton label="Loading the goal" className="px-4 py-4" />
      ) : (
        // The body replaces the loading lines in place: a crossfade at `fast` (DESIGN.md → Motion).
        <div ref={scrollRef} data-result-body="" className="oa-fade-in-fast min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y">
          <div className="mx-auto max-w-xl px-4 py-4 pb-safe">
            <GoalStatusPanel
              goal={goal}
              session={session}
              busy={mutation.isPending}
              onAction={onAction}
              plan={plan ? { plan, todos, reviewing, onOpenPlan } : null}
              evidence={evidence}
              changedFiles={changedFiles}
              onOpenFile={onOpenFile}
            />
          </div>
        </div>
      )}
      <Dialog open={confirmingClear} onOpenChange={setConfirmingClear}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Clear this goal?</DialogTitle>
            <DialogDescription>
              The agent stops working toward it and no new goal turn starts. This can't be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="default" onClick={() => setConfirmingClear(false)}>Cancel</Button>
            <Button type="button" variant="danger" disabled={mutation.isPending} onClick={() => { setConfirmingClear(false); runAction('clear') }}>Clear goal</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
