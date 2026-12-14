/**
 * The decision on the plan: the Plan tab's Approve and Keep going. Approve
 * posts ``/plan/approve``, and the server sends the approval as a user
 * message that starts the work. Changes are not an answer here: the tab's
 * Reply in chat moves the comments to the chat composer, and the message the
 * user sends carries them back to the agent.
 *
 * "Approve and keep going" starts a goal that runs the plan turn after turn.
 * When Settings → Sessions → "Keep going after approval" is on and the plan
 * has a Done when, it is the only answer (``onlyKeepGoing``): every surface
 * drops plain Approve. Its label always says how many turns
 * (``Approve and keep going (10 turns)``): a multi-turn run is never behind
 * a bare "Approve". The turns last for the review's lifetime (the Plan tab
 * may unmount and come back), starting from Settings → Sessions.
 */
import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'

import { approvePlan } from '@/api/client'
import { outcomeHapticFeedback, softHapticFeedback } from '@/lib/haptics'
import { queryKeys } from '@/queries/keys'
import { useGoalSettingsQuery } from '@/queries/useGoalSettingsQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { forgetPlanReviewDraft } from './plan-comments'
import { APPROVAL_IDLE, planApprovalMachine, type PlanApprovalEvent } from './plan-approval-state'
import type { PlanReviewTarget } from './plan-review-state'

export const APPROVE = 'Approve'

/** Matches ``appv3_core::runtime_settings::MAX_GOAL_MAX_TURNS``. */
export const MAX_GOAL_TURNS = 1000
/** Until the goal settings load (``DEFAULT_GOAL_MAX_TURNS``). */
export const DEFAULT_GOAL_TURNS = 50

/** Why the turns typed for Keep going cannot be sent, if they cannot. */
export function turnsError(text: string): string | null {
  const n = Number(text)
  return Number.isInteger(n) && n >= 1 && n <= MAX_GOAL_TURNS ? null : `Turns: a whole number from 1 to ${MAX_GOAL_TURNS}`
}

/** The approve button's words, with the real turn count while Keep going is on. */
export function approveLabel(keepGoing: boolean, turnsText: string): string {
  if (!keepGoing) return APPROVE
  if (turnsError(turnsText)) return `${APPROVE} and keep going`
  const turns = Number(turnsText)
  return `${APPROVE} and keep going (${turns} ${turns === 1 ? 'turn' : 'turns'})`
}

interface Choice {
  reviewId: string | null
  turns: string | null
}

const NO_CHOICE: Choice = { reviewId: null, turns: null }

/** What the reader changed for the open review; Settings decide the rest. */
const useChoice = create<Choice>(() => NO_CHOICE)

/** Test seam. */
export function resetPlanDecisionChoice(): void {
  useChoice.setState(NO_CHOICE)
}

/** The server's 409: the plan moved past the revision shown, or the agent is working. */
function isConflict(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && (cause as { status?: unknown }).status === 409
}

function causeText(cause: unknown): string | null {
  if (cause instanceof Error && cause.message) return cause.message
  return typeof cause === 'string' && cause ? cause : null
}

export function usePlanDecision({
  review,
  doneWhen,
}: {
  review: PlanReviewTarget | null
  /** The plan's Done when; Keep going needs one to check against. */
  doneWhen: string | null | undefined
}) {
  const reviewId = review?.id ?? null
  const queryClient = useQueryClient()
  const markTurnResuming = useAgentStore((s) => s.markTurnResuming)
  // One approval at a time (plan-approval-state). A ref, so a second tap
  // before React re-renders finds the first one out; ``view`` mirrors it.
  const planApproval = useRef(APPROVAL_IDLE)
  const [view, setView] = useState(APPROVAL_IDLE)
  const move = (event: PlanApprovalEvent) => {
    planApproval.current = planApprovalMachine.transition(planApproval.current, event)
    setView(planApproval.current)
  }
  const { data: goalSettings } = useGoalSettingsQuery()
  const stored = useChoice()
  const mine = stored.reviewId === reviewId ? stored : NO_CHOICE

  const defaultTurns = goalSettings?.max_turns ?? DEFAULT_GOAL_TURNS
  const canKeepGoing = Boolean(doneWhen?.trim())
  const onlyKeepGoing = canKeepGoing && (goalSettings?.keep_going_default ?? false)
  const turnsText = mine.turns ?? String(defaultTurns)

  const setTurnsText = (turns: string) => useChoice.setState({ reviewId, turns })

  // The tap ticks as every answer does; the plan going ahead ends in the
  // system's success pattern once the server took it (phones only).
  const send = async (keepGoing: { maxTurns?: number } | undefined) => {
    if (!review || review.agentWorking || !planApprovalMachine.can(planApproval.current, { type: 'submit' })) return
    softHapticFeedback()
    move({ type: 'submit' })
    try {
      await approvePlan(review.sessionId, review.revision, keepGoing ? { keepGoing } : undefined)
      move({ type: 'approved' })
      forgetPlanReviewDraft(review.id)
      // The approval's turn adds its message from the stream; show the
      // "about to respond" dots now.
      markTurnResuming()
      outcomeHapticFeedback('success')
    } catch (cause) {
      const conflict = isConflict(cause)
      move({
        type: 'refused',
        error: conflict ? 'The plan changed or the agent started working. Review it again.' : "Couldn't approve the plan. Try again.",
        errorDetail: causeText(cause),
      })
    } finally {
      void queryClient.invalidateQueries({ queryKey: queryKeys.plan(review.sessionId) })
    }
  }
  const approveAs = (andKeepGoing: boolean) => {
    if (!andKeepGoing || !canKeepGoing) {
      void send(undefined)
      return
    }
    const maxTurns = turnsError(turnsText) ? defaultTurns : Number(turnsText)
    void send(maxTurns === defaultTurns ? {} : { maxTurns })
  }

  return {
    submitting: view.kind === 'submitting',
    /** Approve waits for the agent's turn to end. */
    agentWorking: review?.agentWorking ?? false,
    error: view.kind === 'failed' ? view.error : null,
    /** The raw cause of ``error``, behind Details. */
    errorDetail: view.kind === 'failed' ? view.errorDetail : null,
    canKeepGoing,
    /** Settings make Approve and keep going the one answer: no plain Approve anywhere. */
    onlyKeepGoing,
    /** Turns a goal starts with when the reader changes nothing (Settings → Sessions). */
    defaultTurns,
    turnsText,
    setTurnsText,
    /** Why Approve and keep going cannot be sent with the turns typed, if it cannot. */
    keepGoingTurnsProblem: canKeepGoing ? turnsError(turnsText) : null,
    approveLabel: approveLabel(onlyKeepGoing, turnsText),
    /** The keep-going button's words, with the real turn count. */
    keepGoingLabel: approveLabel(true, turnsError(turnsText) ? String(defaultTurns) : turnsText),
    /** The main answer: plain Approve, or keep going when it is the only one. */
    approve: () => approveAs(onlyKeepGoing),
    /** Approve plainly, or approve and keep going (the composer's two answers). */
    approveAs,
    keepGoingHint: canKeepGoing
      ? "The goal is the plan's Done when. A check confirms it before the goal ends."
      : 'Add a Done when to the plan to keep going',
  }
}

export type PlanDecision = ReturnType<typeof usePlanDecision>
