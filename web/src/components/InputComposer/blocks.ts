/**
 * The blocks a message carries besides its typed text: long pastes, design
 * feedback from a Preview tab and comments from the Plan tab. The composer
 * holds them as chips and writes them after the text on send; text set from
 * outside (restores, history, Edit and resend) has them turned back into chips.
 */
import { composeWithDesignFeedback, designFeedbackPlainText, splitDesignFeedback, type DesignFeedback } from '@/lib/design-feedback'
import { composeWithPastedText, pastedTextPlainText, splitPastedText, type PastedText } from '@/lib/composer/pasted-text'
import { composeWithPlanComments, planCommentsPlainText, splitPlanComments, type PlanCommentsBlock } from '../PlanReview/plan-comments-block'

export interface SplitMessage {
  text: string
  pastedTexts: PastedText[]
  designFeedback: DesignFeedback[]
  planComments: PlanCommentsBlock | null
}

export function splitMessageBlocks(raw: string): SplitMessage {
  // Pastes first: they are read by length, and the others tidy blank lines,
  // which would change a paste's text under them.
  const pasted = splitPastedText(raw)
  const plan = splitPlanComments(pasted.text)
  const design = splitDesignFeedback(plan.text)
  return { text: design.text, pastedTexts: pasted.blocks, designFeedback: design.blocks, planComments: plan.block }
}

/** The typed text, then the pastes, the design feedback and the plan comments. */
export function composeMessageBlocks(
  text: string,
  designFeedback: readonly DesignFeedback[],
  planComments: PlanCommentsBlock | null,
  pastedTexts: readonly PastedText[] = [],
): string {
  return composeWithPlanComments(composeWithDesignFeedback(composeWithPastedText(text, pastedTexts), designFeedback), planComments)
}

/** ``message`` for plain-text surfaces (the queue, the undo notice): each block becomes a one-line summary. */
export function messagePlainText(message: string): string {
  return designFeedbackPlainText(planCommentsPlainText(pastedTextPlainText(message)))
}
