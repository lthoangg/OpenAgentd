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
 *
 * Asked for on a Settings page, it is that page's content instead, under
 * "‹ {page}", which folds or closes it (``useTaskSlot``).
 */
import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, Minus } from 'lucide-react'

import { NoticeLine } from '@/components/NoticeLine'
import { Button } from '@/components/ui/button'
import { CloseButton } from '@/components/ui/close-button'
import { pageLabel } from '@/components/settings/sections'
import { PAGE_BODY, TEXT } from '@/components/settings/tokens'
import { focusQuietly } from '@/lib/focus/quiet'
import { cn } from '@/lib/utils'
import { useTaskCardStore, useTaskSlot } from '@/stores/useTaskCardStore'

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
  const slot = useTaskSlot()
  const page = useTaskCardStore((s) => s.page)

  useLayoutEffect(() => {
    const el = card.current
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (el) focusQuietly(el)
    return () => {
      if (opener?.isConnected && el?.contains(document.activeElement)) focusQuietly(opener)
    }
    // It moves between Settings and the column as Settings opens and closes.
  }, [slot])

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    leave()
  }

  if (slot && page) {
    const parent = pageLabel(page)
    return createPortal(
      <section
        ref={card}
        tabIndex={-1}
        data-task-card=""
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        className="oa-fade-in-fast pointer-events-auto absolute inset-0 overflow-x-hidden overflow-y-auto bg-(--bg-page) text-(--color-text) outline-none"
      >
        <div className={cn(PAGE_BODY, 'pt-4 pb-8')}>
          <Button type="button" variant="quiet" className="-ml-3 mb-2 settings-alone:hidden" aria-label={`Back to ${parent}`} onClick={leave}>
            <ChevronLeft size={12} className="size-3" aria-hidden="true" />
            {parent}
          </Button>
          <header className="flex items-center gap-3 pb-6">
            <h1 id={titleId} className={cn('min-w-0 flex-1', TEXT.pageTitle)}>{title}</h1>
            {actions}
          </header>
          <div className="max-w-prose">{children}</div>
          {footer && <footer className="mt-6 flex phone:*:flex-auto">{footer}</footer>}
        </div>
      </section>,
      slot,
    )
  }

  return (
    <section
      ref={card}
      tabIndex={-1}
      data-task-card=""
      data-swipe-ignore
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      className="pointer-events-auto flex max-h-[min(28rem,calc(var(--app-vh,100svh)-8rem))] w-full flex-col overflow-hidden rounded-menu border border-(--color-border-subtle) bg-(--bg-card) text-(--color-text) shadow-(--shadow-depth) md:w-96"
    >
      <header className="flex shrink-0 items-center gap-1 py-2 pr-2 pl-4">
        <h2 id={titleId} className="min-w-0 flex-1 text-xs font-semibold">{title}</h2>
        {actions}
        {onFold ? (
          <Button type="button" variant="quiet" size="icon" aria-label="Fold" title="Fold (Esc)" onClick={onFold}>
            <Minus size={16} aria-hidden="true" />
          </Button>
        ) : <CloseButton onClick={onClose} />}
      </header>
      <div className="min-h-0 scroll-y overscroll-contain touch-pan-y px-4 pt-0.5 pb-3">{children}</div>
      {footer && <footer className="shrink-0 border-t border-(--color-border-subtle) px-4 py-2">{footer}</footer>}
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
