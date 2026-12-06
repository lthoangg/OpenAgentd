/**
 * The session's work: its task list, its plan (and whether it waits for
 * review), and its goal, with what the header, the palette and the task
 * panel show of them.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { SessionGoal } from '@/api/types'
import { useGoalSessionState } from '@/hooks/useGoalSessionState'
import { failureToast } from '@/lib/failure-toast'
import { goalHeaderState } from '@/lib/work'
import { useGoalControls, useSessionGoalQuery } from '@/queries/useSessionGoalQuery'
import { useClearSessionPlanMutation, useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { useTodosQuery } from '@/queries/useTodosQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { useToastStore } from '@/stores/useToastStore'

/** Where the goal's check stands: ``null`` while no check has ended. */
function checkMark(goal: SessionGoal | null): string | null {
  if (!goal || goal.status === 'cleared') return null
  if (goal.status === 'achieved') return `${goal.id}:met`
  if (goal.status === 'paused' && goal.pause_reason === 'blocked') return `${goal.id}:blocked`
  return goal.rejected_claims > 0 ? `${goal.id}:not-yet:${goal.rejected_claims}` : `${goal.id}:open`
}

/**
 * The Result tab opens by itself when a check ends (met, not yet, blocked)
 * while the chat is on screen: once per outcome, never for the state a
 * session already had when it was opened.
 */
function useResultOpensOnCheck(sessionId: string | null, goal: SessionGoal | null, open: () => void) {
  const seen = useRef<{ sessionId: string | null; mark: string | null } | null>(null)
  const mark = checkMark(goal)
  useEffect(() => {
    const before = seen.current
    if (mark === null) {
      if (before?.sessionId !== sessionId) seen.current = null
      return
    }
    seen.current = { sessionId, mark }
    // The first state seen for a session is where it was, not a check that just ended.
    if (!before || before.sessionId !== sessionId || before.mark === mark) return
    if (!mark.endsWith(':open')) open()
  }, [sessionId, mark, open])
}

export function useSessionWork({ sessionId, workspace, handleOpenResult }: {
  sessionId: string | null
  workspace: string | null
  /** Shows the canvas's Result tab. */
  handleOpenResult: () => void
}) {
  const pushToast = useToastStore((s) => s.push)
  const { data: todosData } = useTodosQuery(sessionId)
  const todos = todosData?.todos ?? []
  const { data: planData } = useSessionPlanQuery(sessionId)
  const plan = planData?.plan ?? null
  const planAwaitingReview = useAgentStore((s) => openQuestion(s)?.kind === 'plan_review')
  const { mutate: clearPlan } = useClearSessionPlanMutation()
  const handleClearPlan = useCallback(() => {
    if (!sessionId) return
    clearPlan(sessionId, {
      onError: (err) => pushToast(failureToast("Couldn't clear the plan", err)),
    })
  }, [sessionId, clearPlan, pushToast])

  // ── Session goal ───────────────────────────────────────────────────────────
  const { data: goalData } = useSessionGoalQuery(sessionId)
  const goal = goalData?.goal ?? null
  useResultOpensOnCheck(sessionId, goal, handleOpenResult)
  // The goal lives in the canvas's Result tab (its actions too): the palette
  // lists one entry that opens it, even before there is a goal, so it can be
  // found; the tab's empty state says how a goal starts.
  const paletteGoal = useMemo(
    () => (workspace ? { onShow: handleOpenResult, active: Boolean(goal && goal.status !== 'cleared') } : undefined),
    [workspace, goal, handleOpenResult],
  )
  // The header's Task list button shows the live goal as a ring and tooltip.
  const goalSession = useGoalSessionState(sessionId, goal)
  const headerGoalState = useMemo(() => goalHeaderState(goal, goalSession, todosData?.todos ?? []), [goal, goalSession, todosData])
  const goalControls = useGoalControls(sessionId)

  return { todos, plan, planAwaitingReview, handleClearPlan, goal, paletteGoal, headerGoalState, goalControls }
}
