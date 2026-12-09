// Questions the lead pauses on (ask_human, plan review): the shapes of
// `/agent/{sid}/question`.


// ── ask_human ────────────────────────────────────────────────────────

export interface QuestionOption {
  label: string
  description?: string | null
  /** The agent's preferred choice. Renders a "Recommended" badge. */
  recommended: boolean
}

export interface QuestionItem {
  question: string
  /** Very short label (<=30 chars) for the stepper tab. */
  header: string
  options: QuestionOption[]
  multiple: boolean
}

/** Wire shape of a `pending_questions` row (history + `GET /{sid}/question`). */
export interface PendingQuestionResponse {
  id: string
  session_id: string
  tool_call_id: string
  questions: QuestionItem[]
  created_at: string
  /** ``plan_review`` for a plan review (``plan`` with ``submit: true``); absent for ``ask_human``. */
  kind?: string | null
  plan_revision?: number | null
}

export interface PendingQuestionEnvelope {
  question: PendingQuestionResponse | null
}

/** A question the lead is suspended on, awaiting the user's reply. */
export interface PendingQuestion {
  id: string
  sessionId: string
  toolCallId: string
  questions: QuestionItem[]
  /** ``plan_review`` when the lead waits on a plan review (``plan`` with ``submit: true``). */
  kind?: 'plan_review'
  /** The plan revision the review was opened for. */
  planRevision?: number
  /**
   * A plain ``ask_human`` question (no ``kind``), which expires unanswered
   * (``appv3_agent::question_expiry``). A confirmation, a plan review or any
   * other card waits for the person.
   */
  expires?: boolean
}

/** The answer to ``POST /agent/{sid}/question/{qid}/answer``. */
export interface QuestionResolveResult {
  status: string
  /** False when the answer was saved but the turn could not be restarted. */
  resumed: boolean
}
