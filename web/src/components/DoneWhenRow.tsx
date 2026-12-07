/**
 * DoneWhenRow — the finish line at the end of the task list: the plan's
 * Done when and whether the goal's completion check has confirmed it.
 * Quiet while the tasks are open, orange while the check is next, blue once
 * met.
 *
 * The flag sits on its own line above the criteria: beside them it left an
 * empty gutter under itself and squeezed the criteria into a narrow column
 * in the 20rem task popover.
 */
import { InlineCodeText } from '@/components/InlineCodeText'
import { cn } from '@/lib/utils'
import type { DoneWhen, DoneWhenState } from '@/lib/work'

const FLAG_CLASS: Record<DoneWhenState, string> = {
  open: 'text-(--color-text-muted)',
  waiting: 'text-(--color-text-muted)',
  checking: 'text-(--accent-orange-text)',
  met: 'text-(--accent-green-text)',
}

export function DoneWhenRow({ doneWhen, className }: { doneWhen: DoneWhen; className?: string }) {
  return (
    <div
      data-done-when={doneWhen.state}
      // Only the flag carries the state colour; the row stays on the card.
      className={cn('mt-1 flex flex-col gap-1 border-t border-dashed border-(--color-border-subtle) px-3.5 py-2', className)}
    >
      <span className={cn('text-xs font-medium', FLAG_CLASS[doneWhen.state])}>Done when</span>
      <div className="min-w-0 text-xs leading-4 text-(--color-text-2)">
        <p className="break-words"><InlineCodeText text={doneWhen.text} /></p>
        <p className="mt-0.5 text-meta text-(--color-text-muted)">{doneWhen.note}</p>
      </div>
    </div>
  )
}
