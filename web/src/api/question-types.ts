// Questions the lead pauses on (ask_human, plan review): the shapes of
// `/agent/{sid}/question`.


// ── ask_human ────────────────────────────────────────────────────────

interface QuestionOption {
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
  /** When a plain question expires; absent for a card that waits. */
  expires_at?: string
  /** The card's kind (``confirm_change``, ...); absent for ``ask_human``. */
  kind?: string | null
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
  /**
   * When a plain ``ask_human`` question expires unanswered, in epoch ms
   * (``appv3_agent::question_expiry``). Unset for a confirmation, a plan
   * review or any other card that waits for the person. Past for a question
   * a server restart left open.
   */
  expiresAt?: number
}

/** The answer to ``POST /agent/{sid}/question/{qid}/answer``. */
export interface QuestionResolveResult {
  status: string
  /** False when the answer was saved but the turn could not be restarted. */
  resumed: boolean
}
