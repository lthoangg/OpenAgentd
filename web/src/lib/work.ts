/**
 * Plan and goal read as one chain: the plan says what and why, Done when is
 * the finish line, and the goal is the plan running on its own. These pure
 * helpers give every surface (the Plan and Result tabs) the same words for
 * where that chain stands.
 */
import type { SessionGoal, SessionPlan } from '@/api/types'
import { pauseReasonLabel } from '@/lib/goal'
import { PLAN_STATUS_LABEL, isPlanGoal, planStatus } from '@/lib/plan'

/**
 * The plan's status as one line, with its goal folded in while the goal runs
 * it: "Approved, running", "Approved, paused: turn limit". Without a goal
 * running the plan it is the plan's own status.
 */
export function workStatusLabel(
  plan: SessionPlan,
  reviewing: boolean,
  progress: { goal?: SessionGoal | null } = {},
): string {
  const status = planStatus(plan, reviewing, progress)
  const goal = progress.goal
  if (status !== 'approved' || !isPlanGoal(goal, plan)) return PLAN_STATUS_LABEL[status]
  if (goal.status === 'paused') {
    return goal.pause_reason === 'blocked' ? 'Approved, blocked' : `Approved, paused: ${pauseReasonLabel(goal.pause_reason)}`
  }
  return 'Approved, running'
}
