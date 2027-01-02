/**
 * Comments on a page or a file: the removable chip in the composer and the card a sent message shows instead of the raw block.
 */
import { MessageSquare } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AttachmentChip, CHIP_BODY_CLASS } from '@/components/composer/AttachmentChip'
import { type DesignFeedback, designFeedbackSummary, PASSAGE_ELEMENT } from '@/lib/design-feedback'

/** ``localhost:5173/pricing`` */
function shortWhere(where: string): string {
  return where.replace(/^https?:\/\//, '')
}

function PinNumber({ n }: { n: number }) {
  return (
    <span className="mt-px flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-(--color-accent) px-1 text-meta font-semibold text-(--color-text-on-accent)">
      {n}
    </span>
  )
}

/** The composer's chips, one per batch sent from a page or a file. */
export function DesignFeedbackChips({ items, onRemove }: { items: readonly DesignFeedback[]; onRemove: (index: number) => void }) {
  return items.map((feedback, index) => (
    <AttachmentChip key={index} removeLabel="Remove comments" onRemove={() => onRemove(index)}>
      <Tooltip>
        <TooltipTrigger
          render={
            <span className={CHIP_BODY_CLASS}>
              <MessageSquare size={16} className="shrink-0 text-(--color-text-muted)" aria-hidden="true" />
              <span className="shrink-0">{designFeedbackSummary(feedback)}</span>
              <span className="truncate font-mono text-meta text-(--color-text-muted)">{shortWhere(feedback.where)}</span>
            </span>
          }
        />
        <TooltipContent className="max-w-72">
          <ol className="space-y-0.5">
            {feedback.items.slice(0, 6).map((item) => (
              <li key={item.n} className="truncate">
                {item.n}. {item.comment.split('\n')[0]}
              </li>
            ))}
            {feedback.items.length > 6 && <li>…</li>}
          </ol>
        </TooltipContent>
      </Tooltip>
    </AttachmentChip>
  ))
}

/** A sent block, as the user sees it in the chat. */
export function DesignFeedbackCard({ feedback, onMentionFileOpen }: { feedback: DesignFeedback; onMentionFileOpen?: (path: string) => void }) {
  return (
    <section
      aria-label={designFeedbackSummary(feedback)}
      className="w-full min-w-0 rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-3 py-2 text-left text-xs text-(--color-text)"
    >
      <p className="flex min-w-0 items-center gap-2 text-(--color-text-muted)">
        <MessageSquare size={16} className="shrink-0" aria-hidden="true" />
        <span className="shrink-0">{designFeedbackSummary(feedback)}</span>
        <span className="min-w-0 truncate font-mono text-meta text-(--color-text-muted)">
          {shortWhere(feedback.where)}
          {feedback.device ? `, ${feedback.device}` : ''}
        </span>
      </p>
      <ol className="mt-2 space-y-2">
        {feedback.items.map((item) => {
          const fileRef = item.source?.startsWith('@') ? item.source.slice(1) : null
          return (
            <li key={item.n} className="flex gap-2">
              <PinNumber n={item.n} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-meta text-(--color-text-muted)">
                  {[item.element === PASSAGE_ELEMENT ? '' : item.element, item.text && `"${item.text}"`].filter(Boolean).join(' ')}
                  {item.page ? `, ${item.page}` : ''}
                  {item.source && ', '}
                  {fileRef && onMentionFileOpen ? (
                    <button
                      type="button"
                      data-mention-kind="file"
                      onClick={() => onMentionFileOpen(fileRef)}
                      className="rounded-control text-(--color-text) underline decoration-(--color-border-strong) underline-offset-2 hover:decoration-current"
                    >
                      {item.source}
                    </button>
                  ) : (
                    item.source && <span className={fileRef ? 'text-(--color-text)' : undefined}>{item.source}</span>
                  )}
                </p>
                <p className="mt-0.5 leading-relaxed break-words whitespace-pre-wrap [overflow-wrap:anywhere]">{item.comment}</p>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
