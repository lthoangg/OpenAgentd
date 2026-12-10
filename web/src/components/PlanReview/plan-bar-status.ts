/**
 * The plan's status as a phone's canvas bar says it under the chat's title
 * ("Canvas · Plan · rev 2 · Needs you"), where the Plan tab elsewhere draws a
 * toolbar row with a chip: the same words (``workStatusLabel``).
 */
import type { SessionGoal, SessionPlan } from '@/api/types'
import { workStatusLabel } from '@/lib/work'
import { useSessionGoalQuery } from '@/queries/useSessionGoalQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { planSubmitted } from './plan-review-state'

export function planBarStatus(plan: SessionPlan, reviewing: boolean, goal: SessionGoal | null | undefined): string {
  const label = workStatusLabel(plan, reviewing, { goal })
  return plan.revision === undefined ? label : `rev ${plan.revision} · ${label}`
}

/** The bar's status for this chat's plan, or null without one. */
export function usePlanBarStatus(plan: SessionPlan | null, sessionId: string | null, enabled: boolean): string | null {
  const working = useAgentStore((s) => isRunLive(s.sessionRun))
  const reviewing = planSubmitted(plan) && !working
  const { data } = useSessionGoalQuery(enabled ? sessionId : null)
  if (!plan || !enabled) return null
  return planBarStatus(plan, reviewing, data?.goal)
}
