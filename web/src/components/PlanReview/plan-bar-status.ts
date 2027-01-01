/**
 * The plan's status as a phone's canvas bar says it under the chat's title
 * ("Canvas, revision 2"), where the Plan tab elsewhere draws a toolbar row.
 * A plan that waits for you adds no word: the answers are on the page.
 */
import type { SessionGoal, SessionPlan } from '@/api/types'
import { workStatusLabel } from '@/lib/work'
import { useSessionGoalQuery } from '@/queries/useSessionGoalQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { planSubmitted } from '@/lib/plan'

export function planBarStatus(plan: SessionPlan, reviewing: boolean, goal: SessionGoal | null | undefined): string {
  const label = reviewing ? null : workStatusLabel(plan, reviewing, { goal }).toLowerCase()
  return [plan.revision !== undefined && `revision ${plan.revision}`, label].filter(Boolean).join(', ')
}

/** The bar's status for this chat's plan, or null without one. */
export function usePlanBarStatus(plan: SessionPlan | null, sessionId: string | null, enabled: boolean): string | null {
  const working = useAgentStore((s) => isRunLive(s.sessionRun))
  const reviewing = planSubmitted(plan) && !working
  const { data } = useSessionGoalQuery(enabled ? sessionId : null)
  if (!plan || !enabled) return null
  return planBarStatus(plan, reviewing, data?.goal)
}
