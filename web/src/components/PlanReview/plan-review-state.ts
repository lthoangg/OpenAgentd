/**
 * Where the session plan stands with its reviewer, read from the plan
 * itself (``SessionPlan.review``), not from an open question: submitting a
 * plan ends the agent's turn and holds nothing open.
 *
 * - **Approvable**: the plan's current revision is not approved. Approve
 *   and comments are offered for it, submitted or not; Approve waits while
 *   the agent works (``agentWorking``) and comes back for whatever revision
 *   it leaves.
 * - **Waiting** (``submitted``): the agent submitted it and it waits for the
 *   user. Only this adds "Needs you" (the strip above the composer, the
 *   chips, and the session's ``needs_input`` everywhere it is listed).
 */
import type { SessionPlan } from '@/api/types'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'

/** The agent submitted the plan and it waits for the user's decision. */
export function planSubmitted(plan: SessionPlan | null | undefined): boolean {
  return plan?.review?.state === 'in_review'
}

/** The plan's current revision can be approved: it exists and is not approved yet. */
export function planApprovable(plan: SessionPlan | null | undefined): plan is SessionPlan & { revision: number } {
  return Boolean(plan) && plan?.revision !== undefined && plan.approved_revision !== plan.revision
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
