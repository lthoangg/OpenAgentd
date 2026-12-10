/**
 * RunStatusAnnouncer — one visually hidden live region that tells screen
 * readers when the open session's agent starts or finishes a turn, and when
 * it stops to ask the user something or ends on a plan to review. Switching sessions stays silent: only
 * changes within the same session are news.
 */
import { useEffect, useRef, useState } from 'react'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { planReviewLabel } from '@/lib/status'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { planSubmitted } from './PlanReview/plan-review-state'

export function RunStatusAnnouncer() {
  const sessionId = useAgentStore((s) => s.sessionId)
  const working = useAgentStore((s) => isRunLive(s.sessionRun))
  const question = useAgentStore(openQuestion)
  const { data: planData } = useSessionPlanQuery(sessionId)
  const plan = planData?.plan ?? null
  const planWaits = planSubmitted(plan) && !working
  const planRevision = plan?.revision ?? null
  const [message, setMessage] = useState('')
  const last = useRef({ sessionId, working, questionId: question?.id ?? null, planWaits })

  useEffect(() => {
    const prev = last.current
    const questionId = question?.id ?? null
    last.current = { sessionId, working, questionId, planWaits }
    if (prev.sessionId !== sessionId) return
    if (questionId && questionId !== prev.questionId) {
      setMessage(`Needs you: ${question?.questions[0]?.question ?? 'A question'}`)
      return
    }
    if (planWaits && !prev.planWaits) {
      setMessage(planReviewLabel(planRevision))
      return
    }
    if (working !== prev.working) setMessage(working ? 'Agent is working' : 'Turn finished')
  }, [sessionId, working, question, planWaits, planRevision])

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  )
}
