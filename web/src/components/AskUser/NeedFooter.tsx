/**
 * The footer of a card that needs the user (a question, a secret request):
 * the hint at the left, the actions at the right, laid out like
 * ``NeedFrame``'s own footer under a plan, so every "needs you" card ends
 * the same way whether it is pinned above the composer or in the
 * transcript. It never scrolls: the card's body does.
 *
 * The hint keeps 12px text and a 12rem basis (not the plan's 11px line): it
 * carries what Send will do, and on a phone the buttons wrap under it rather
 * than squeezing it to one word a line.
 */
import type { ReactNode } from 'react'

export function NeedFooter({ hint, hintId, children }: {
  hint?: ReactNode
  /** For ``aria-describedby`` on the main action. */
  hintId?: string
  children: ReactNode
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 px-3 pb-3">
      {hint ? <span id={hintId} className="mr-auto flex-1 basis-48 pl-1 text-xs text-(--color-text-muted)">{hint}</span> : null}
      {children}
    </div>
  )
}
