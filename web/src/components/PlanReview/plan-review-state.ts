/**
 * Where the session plan stands with its reviewer, read from the plan
 * itself (``SessionPlan.review``). Submitting a plan holds the agent's turn
 * on it until the user decides; a message that is not a decision, or Stop,
 * withdraws it (a draft again, until the agent submits it once more).
 *
 * - **Approvable**: the agent submitted the plan's current revision and it
 *   waits for the user. Approve and comments are offered only then; a draft
 *   or a withdrawn plan offers neither, so Approve never stays on screen
 *   after the conversation moved on.
 * - **Waiting** (``submitted``): the agent submitted it and it waits for the
 *   user. Only this adds "Needs you" (the strip above the composer, the
 *   chips, and the session's ``needs_input`` everywhere it is listed).
 */
import type { SessionPlan } from '@/api/types'
import { planSubmitted } from '@/lib/plan'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'

/** The plan's current revision can be approved: the agent submitted it and it waits for the user. */
export function planApprovable(plan: SessionPlan | null | undefined): plan is SessionPlan & { revision: number } {
  return Boolean(plan) && plan?.revision !== undefined && plan.approved_revision !== plan.revision && planSubmitted(plan)
}

/** The key of a session's plan comments and choices: one per session, so they survive a new revision. */
export function planDraftId(sessionId: string): string {
  return `plan:${sessionId}`
}

/** The plan a decision would answer. */
export interface PlanReviewTarget {
  /** Keys the review's comments and choices (``planDraftId``). */
  id: string
  sessionId: string
  /** The revision Approve approves (the plan's current one). */
  revision: number
  /** The agent submitted it: it waits for the user. */
  submitted: boolean
  /** A turn runs: Approve waits for it to end. */
  agentWorking: boolean
}

export function planReviewTarget(plan: SessionPlan | null | undefined, sessionId: string | null, agentWorking: boolean): PlanReviewTarget | null {
  if (!sessionId || !planApprovable(plan)) return null
  return { id: planDraftId(sessionId), sessionId, revision: plan.revision, submitted: planSubmitted(plan), agentWorking }
}

/** The open chat's plan and what a decision on it would answer. */
export function usePlanReview(sessionId: string | null) {
  const { data } = useSessionPlanQuery(sessionId)
  const plan = data?.plan ?? null
  const agentWorking = useAgentStore((s) => isRunLive(s.sessionRun))
  const target = planReviewTarget(plan, sessionId, agentWorking)
  return {
    plan,
    target,
    /** Submitted and nobody is at work on it: the user's turn ("Needs you"). */
    waiting: Boolean(target?.submitted) && !agentWorking,
  }
}
