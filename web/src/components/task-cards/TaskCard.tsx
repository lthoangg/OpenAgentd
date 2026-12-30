/**
 * TaskCard — something to read, or a task that waits on another app or
 * device, beside the work instead of over it (design/navigation.md →
 * Notices). It sits in the notices column: no scrim, no focus trap, and the
 * page behind keeps working, Settings included (its focus trap lets Tab
 * through to the column, ``useModalFocus``).
 *
 * It takes the focus as it opens, because a press just asked for it, and
 * gives it back as it leaves if it still has it. Escape inside it is its own.
 */
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'

import { CloseButton } from '@/components/ui/close-button'
import { focusQuietly } from '@/lib/focus/quiet'

export function TaskCard({ title, actions, onClose, children }: {
  title: string
  /** Quiet buttons before ×. */
  actions?: ReactNode
  onClose: () => void
  children: ReactNode
}) {
  const card = useRef<HTMLElement>(null)
  const titleId = useId()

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
        onClose()
      }}
      className="pointer-events-auto flex max-h-[min(28rem,calc(var(--app-vh,100svh)-8rem))] w-full flex-col overflow-hidden rounded-menu border border-(--color-border-subtle) bg-(--bg-card) text-(--color-text) shadow-(--shadow-depth) md:w-96"
    >
      <header className="flex shrink-0 items-center gap-1 py-1.5 pr-1.5 pl-3.5">
        <h2 id={titleId} className="min-w-0 flex-1 text-xs font-semibold">{title}</h2>
        {actions}
        <CloseButton onClick={onClose} />
      </header>
      <div className="min-h-0 scroll-y overscroll-contain touch-pan-y px-3.5 pt-0.5 pb-3.5">{children}</div>
    </section>
  )
}
