/**
 * Where the session plan stands, read with its goal: a draft, awaiting
 * review, approved, changed since approval, or done. Pure, so the Plan tab,
 * the Result tab and the plan row agree.
 */
import type { SessionGoal, SessionPlan } from '@/api/types'
import type { ChipTone } from '@/lib/status'

export type PlanStatus = 'review' | 'approved' | 'changed' | 'draft' | 'done'

export const PLAN_STATUS_LABEL: Record<PlanStatus, string> = {
  // The same words as every other place a waiting plan shows (``planReviewLabel``).
  review: 'Needs you',
  approved: 'Approved',
  changed: 'Changed since approval',
  draft: 'Draft',
  done: 'Done',
}

/**
 * The chip tone of a plan status, the same in the Plan tab, the Result tab
 * and the plan row: awaiting review asks for a look, approved went well; done,
 * a draft or a change since approval is neutral. Done is quiet, never green
 * (design/rulebook.md → Status): the Result tab's Met chip is the green.
 */
export function planStatusTone(status: PlanStatus): ChipTone {
  if (status === 'review') return 'warning'
  if (status === 'approved') return 'success'
  return 'neutral'
}

/** The goal a plan is read with. */
export interface PlanProgress {
  goal?: SessionGoal | null
}

/** Whether ``goal`` runs ``plan``: approving it with Keep going made the plan's Done when its objective. */
export function isPlanGoal(goal: SessionGoal | null | undefined, plan: SessionPlan): goal is SessionGoal {
  const doneWhen = plan.done_when?.trim()
  return Boolean(goal && goal.status !== 'cleared' && doneWhen && goal.objective.trim() === doneWhen)
}

/** The plan's status. An approved plan is done once its goal is achieved. */
export function planStatus(plan: SessionPlan, reviewing: boolean, progress: PlanProgress = {}): PlanStatus {
  if (reviewing) return 'review'
  const approved = plan.approved_revision
  if (approved === null || approved === undefined) return 'draft'
  if (plan.revision !== undefined && plan.revision > approved) return 'changed'
  const goal = isPlanGoal(progress.goal, plan) ? progress.goal : null
  return goal?.status === 'achieved' ? 'done' : 'approved'
}

/** The plan's `# ` title, if it has one. */
export function planTitle(content: string): string | null {
  const line = content.split('\n').find((l) => /^#\s+\S/.test(l))
  return line ? line.replace(/^#\s+/, '').trim() : null
}
