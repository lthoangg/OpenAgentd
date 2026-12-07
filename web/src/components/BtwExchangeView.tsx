import type { BtwExchange } from '@/queries/useSideQuestionsQuery'
import { MarkdownBlock } from '@/utils/markdown'

/** One side question and its answer (also the dock tab's rows). */
export function ExchangeView({ exchange, sessionId }: { exchange: BtwExchange; sessionId: string }) {
  const streaming = exchange.status === 'streaming'
  return (
    <div className="flex flex-col gap-1.5">
      <p className="whitespace-pre-wrap break-words text-(--color-text-muted)">{exchange.question}</p>
      {exchange.answer ? (
        <MarkdownBlock content={exchange.answer} sessionId={sessionId} isStreaming={streaming && exchange.live} />
      ) : streaming ? (
        <p role="status"><span className="oa-shimmer">Thinking…</span></p>
      ) : null}
      {exchange.status === 'error' && (
        <p role="alert" className="text-(--color-error)">{exchange.error || 'The side question failed.'}</p>
      )}
      {exchange.status === 'stopped' && <p className="text-(--color-text-muted)">Stopped.</p>}
    </div>
  )
}

/** The words both side-question surfaces use (the panel over the composer and the canvas tab), so they cannot drift. */
export const SIDE_QUESTIONS_COPY = {
  title: 'Side questions',
  note: 'Not added to the chat',
  emptyTitle: 'No side questions yet',
  emptyBody: 'Type /btw and a question to ask one without adding it to the chat.',
  /** "…": it opens a confirmation. */
  clearLabel: 'Delete side questions…',
  confirmTitle: 'Delete all side questions?',
  confirmBody: "Every side question and answer of this chat is deleted. They were never part of the chat, and this can't be undone.",
  confirmLabel: 'Delete side questions',
} as const
