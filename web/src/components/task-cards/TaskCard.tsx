/**
 * TaskCard — something to read, or a task that waits on another app or
 * device, beside the work instead of over it (design/navigation.md →
 * Notices). It sits in the notices column: no scrim, no focus trap, and the
 * page behind keeps working, Settings included (its focus trap lets Tab
 * through to the column, ``useModalFocus``).
 *
 * It takes the focus as it opens, because a press just asked for it, and
 * gives it back as it leaves if it still has it. Escape inside it is its own.
 *
 * A task that waits has ``onFold`` instead of ``onClose``: folding it shows
 * its ``TaskLine`` in the same place while it goes on, and only its own
 * named button (Cancel sign-in) ends it.
 */
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Minus } from 'lucide-react'

import { NoticeLine } from '@/components/NoticeLine'
import { Button } from '@/components/ui/button'
import { CloseButton } from '@/components/ui/close-button'
import { focusQuietly } from '@/lib/focus/quiet'

export function TaskCard({ title, actions, footer, onClose, onFold, children }: {
  title: string
  /** Quiet buttons before ×. */
  actions?: ReactNode
  /** The task's own buttons, under the part that scrolls: always in sight. */
  footer?: ReactNode
  children: ReactNode
} & ({ onClose: () => void; onFold?: undefined } | { onFold: () => void; onClose?: undefined })) {
  const card = useRef<HTMLElement>(null)
  const titleId = useId()
  const leave = onFold ?? onClose

  useLayoutEffect(() => {
    const el = card.current
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (el) focusQuietly(el)
    return () => {
      if (opener?.isConnected && el?.contains(document.activeElement)) focusQuietly(opener)
    }
  }, [])

  return (
    <section
      ref={card}
      tabIndex={-1}
      data-task-card=""
      data-swipe-ignore
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        leave()
      }}
      className="pointer-events-auto flex max-h-[min(28rem,calc(var(--app-vh,100svh)-8rem))] w-full flex-col overflow-hidden rounded-menu border border-(--color-border-subtle) bg-(--bg-card) text-(--color-text) shadow-(--shadow-depth) md:w-96"
    >
      <header className="flex shrink-0 items-center gap-1 py-1.5 pr-1.5 pl-3.5">
        <h2 id={titleId} className="min-w-0 flex-1 text-xs font-semibold">{title}</h2>
        {actions}
        {onFold ? (
          <Button type="button" variant="quiet" size="icon-sm" aria-label="Fold" title="Fold (Esc)" onClick={onFold}>
            <Minus size={14} aria-hidden="true" />
          </Button>
        ) : <CloseButton onClick={onClose} />}
      </header>
      <div className="min-h-0 scroll-y overscroll-contain touch-pan-y px-3.5 pt-0.5 pb-3.5">{children}</div>
      {footer && <footer className="shrink-0 border-t border-(--color-border-subtle) px-3.5 py-2.5">{footer}</footer>}
    </section>
  )
}

/** A folded task: what it waits for, and its buttons, the last one opening it again. */
export function TaskLine({ text, children }: { text: string; children: ReactNode }) {
  const line = useRef<HTMLDivElement>(null)
  // Folded from a card whose opener is gone: the focus stays with the task.
  useLayoutEffect(() => {
    if (document.activeElement !== document.body) return
    const open = Array.from(line.current?.querySelectorAll('button') ?? []).at(-1)
    if (open) focusQuietly(open)
  }, [])
  return (
    <div ref={line} data-task-line="" className="flex max-w-full justify-end">
      <NoticeLine text={text}>{children}</NoticeLine>
    </div>
  )
}
