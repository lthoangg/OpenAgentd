/**
 * An error shown in place (under a field, in a dialog), the way a failure
 * toast reads (lib/failure-toast): one plain sentence, and the machine's
 * words (HTTP 500, JSON, a stack) kept for ErrorDetails rather than printed
 * inline. The error's own text is the sentence when a person wrote it.
 *
 *   const failure = inlineFailure(err, "Couldn't move the workspace.")
 *   <p role="alert">{failure.sentence}</p>
 *   <ErrorDetails of="the move" error={failure.raw} />
 */
import { failureSentence } from '@/lib/failure-toast'

export interface InlineFailure {
  /** What to show: the error's sentence, or the caller's. */
  sentence: string
  /** The raw text when it is not the sentence, for ErrorDetails; null otherwise. */
  raw: string | null
}

function rawText(err: unknown): string {
  if (err instanceof Error) return err.message.trim()
  return typeof err === 'string' ? err.trim() : ''
}

export function inlineFailure(err: unknown, fallback: string): InlineFailure {
  const said = failureSentence(err)
  if (said) return { sentence: said, raw: null }
  const raw = rawText(err)
  return { sentence: fallback, raw: raw || null }
}
