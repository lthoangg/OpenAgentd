/**
 * RunStatusAnnouncer — one visually hidden live region that tells screen
 * readers when the open session's agent starts or finishes a turn, and when
 * it waits for an approval, stops to ask the user something or ends on a plan
 * to review. Switching sessions stays silent: only changes within the same
 * session are news.
 */
import { useEffect, useRef, useState } from 'react'
import { approvalTitle } from '@/components/Approval/approval-content'
import { useAgentStore } from '@/stores/useAgentStore'
import { useOpenApproval } from '@/stores/useApprovalStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { planReviewLabel } from '@/lib/status'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
import { planSubmitted } from '@/lib/plan'

/** The most of a command that is read out; the card shows the rest. */
const SUBJECT_CHARS = 200

function spokenSubject(subject: string): string {
  const line = subject.split('\n', 1)[0]
  return line.length > SUBJECT_CHARS ? `${line.slice(0, SUBJECT_CHARS)}…` : line
}

export function RunStatusAnnouncer() {
  const sessionId = useAgentStore((s) => s.sessionId)
  const working = useAgentStore((s) => isRunLive(s.sessionRun))
  const approval = useOpenApproval(sessionId)
  const question = useAgentStore(openQuestion)
  const { data: planData } = useSessionPlanQuery(sessionId)
  const plan = planData?.plan ?? null
  const planWaits = planSubmitted(plan) && !working
  const planRevision = plan?.revision ?? null
  const [message, setMessage] = useState('')
  const last = useRef({ sessionId, working, approvalId: approval?.approvalId ?? null, questionId: question?.id ?? null, planWaits })

  useEffect(() => {
    const prev = last.current
    const questionId = question?.id ?? null
    const approvalId = approval?.approvalId ?? null
    last.current = { sessionId, working, approvalId, questionId, planWaits }
    if (prev.sessionId !== sessionId) return
    if (approval && approvalId !== prev.approvalId) {
      setMessage(`Needs you: ${approvalTitle(approval)} ${spokenSubject(approval.subject)}`)
      return
    }
    if (questionId && questionId !== prev.questionId) {
      setMessage(`Needs you: ${question?.questions[0]?.question ?? 'A question'}`)
      return
    }
    if (planWaits && !prev.planWaits) {
      setMessage(planReviewLabel(planRevision))
      return
    }
    if (working !== prev.working) setMessage(working ? 'Agent is working' : 'Turn finished')
    // Emptied, so the next approval is read even when it asks the same.
    else if (prev.approvalId && !approvalId) setMessage('')
  }, [sessionId, working, approval, question, planWaits, planRevision])

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  )
}
