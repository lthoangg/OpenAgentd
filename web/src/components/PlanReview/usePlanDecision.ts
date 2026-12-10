/**
 * The decision on the plan: the Plan tab's Approve and Keep going. Approve
 * posts ``/plan/approve``, and the server sends the approval as a user
 * message that starts the work. Changes are not an answer here: the tab's
 * Reply in chat moves the comments to the chat composer, and the message the
 * user sends carries them back to the agent.
 *
 * "Approve and keep going" starts a goal that runs the plan turn after turn.
 * Whenever it is on, the approve label says so and how many turns
 * (``Approve and keep going (10 turns)``): a multi-turn run is never behind
 * a bare "Approve". The tick and the turns last for the review's lifetime
 * (the Plan tab may unmount and come back), starting from Settings → Sessions.
 */
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'

import { approvePlan } from '@/api/client'
import { outcomeHapticFeedback, softHapticFeedback } from '@/lib/haptics'
import { queryKeys } from '@/queries/keys'
import { useGoalSettingsQuery } from '@/queries/useGoalSettingsQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { forgetPlanReviewDraft } from './plan-comments'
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
  keepGoing: boolean | null
  turns: string | null
}

const NO_CHOICE: Choice = { reviewId: null, keepGoing: null, turns: null }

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

interface Submission {
  submitting: boolean
  error: string | null
  errorDetail: string | null
}

const IDLE: Submission = { submitting: false, error: null, errorDetail: null }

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
  const [submission, setSubmission] = useState<Submission>(IDLE)
  const { data: goalSettings } = useGoalSettingsQuery()
  const stored = useChoice()
  const mine = stored.reviewId === reviewId ? stored : NO_CHOICE

  const defaultTurns = goalSettings?.max_turns ?? DEFAULT_GOAL_TURNS
  const canKeepGoing = Boolean(doneWhen?.trim())
  const keepGoing = canKeepGoing && (mine.keepGoing ?? goalSettings?.keep_going_default ?? false)
  const turnsText = mine.turns ?? String(defaultTurns)
  const turnsProblem = keepGoing ? turnsError(turnsText) : null

  const choose = (patch: Partial<Pick<Choice, 'keepGoing' | 'turns'>>) =>
    useChoice.setState((prev) => ({
      reviewId,
      keepGoing: prev.reviewId === reviewId ? prev.keepGoing : null,
      turns: prev.reviewId === reviewId ? prev.turns : null,
      ...patch,
    }))

  // The tap ticks as every answer does; the plan going ahead ends in the
  // system's success pattern once the server took it (phones only).
  const send = async (keepGoing: { maxTurns?: number } | undefined) => {
    if (!review || review.agentWorking || submission.submitting) return
    softHapticFeedback()
    setSubmission({ ...IDLE, submitting: true })
    try {
      await approvePlan(review.sessionId, review.revision, keepGoing ? { keepGoing } : undefined)
      setSubmission(IDLE)
      forgetPlanReviewDraft(review.id)
      // The approval's turn adds its message from the stream; show the
      // "about to respond" dots now.
      markTurnResuming()
      outcomeHapticFeedback('success')
    } catch (cause) {
      const conflict = isConflict(cause)
      setSubmission({
        submitting: false,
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
    submitting: submission.submitting,
    /** Approve waits for the agent's turn to end. */
    agentWorking: review?.agentWorking ?? false,
    error: submission.error,
    /** The raw cause of ``error``, behind Details. */
    errorDetail: submission.errorDetail,
    canKeepGoing,
    keepGoing,
    /** Turns a goal starts with when the reader changes nothing (Settings → Sessions). */
    defaultTurns,
    setKeepGoing: (next: boolean) => choose({ keepGoing: next }),
    turnsText,
    setTurnsText: (next: string) => choose({ turns: next }),
    turnsProblem,
    /** Why Approve and keep going cannot be sent with the turns typed, if it cannot. */
    keepGoingTurnsProblem: canKeepGoing ? turnsError(turnsText) : null,
    approveLabel: approveLabel(keepGoing, turnsText),
    /** The keep-going button's words, with the real turn count. */
    keepGoingLabel: approveLabel(true, turnsError(turnsText) ? String(defaultTurns) : turnsText),
    approve: () => approveAs(keepGoing),
    /** Approve plainly, or approve and keep going (the composer's two answers). */
    approveAs,
    keepGoingHint: canKeepGoing
      ? "The goal is the plan's Done when. A check confirms it before the goal ends."
      : 'Add a Done when to the plan to keep going',
  }
}

export type PlanDecision = ReturnType<typeof usePlanDecision>
