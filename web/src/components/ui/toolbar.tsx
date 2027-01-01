/**
 * CanvasToolbar — the one header row over a canvas tab or pane (a diff, a
 * file, an attachment, a command, the plan, Git, side questions, Usage,
 * Automations). 32px at least (--spacing-toolbar; a touch-sized control may
 * grow it), the subtle hairline under it and no fill of its own, so every
 * tab opens onto its content the same way.
 *
 * Slots, left to right: `leading` (a Back icon button), `title` (one line,
 * truncated, its full text as a hint only while it is cut), `meta` (chips and counts beside the
 * title), `children` (anything else, such as a tab list) and `actions` (icon
 * buttons and small buttons, packed at the end).
 *
 * With ``into`` (a covering canvas's tab strip on a touch tablet) it draws no
 * row: `meta`, `children` and `actions` go in there, and the tab is the title.
 */
import type { ComponentPropsWithRef, ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { cn } from '@/lib/utils'

export const CANVAS_TOOLBAR_CLASS =
  'flex min-h-(--spacing-toolbar) shrink-0 items-center gap-2 border-b border-(--color-border-subtle) py-0.5 pr-1 pl-3'

interface CanvasToolbarProps extends Omit<ComponentPropsWithRef<'div'>, 'title'> {
  leading?: ReactNode
  title?: ReactNode
  /** Draw the title in mono (a path or a file name). */
  mono?: boolean
  meta?: ReactNode
  actions?: ReactNode
  /** Where to put the meta and actions instead of drawing a row. */
  into?: HTMLElement | null
}

export function CanvasToolbar({ leading, title, mono = false, meta, actions, into, children, className, ...props }: CanvasToolbarProps) {
  if (into) {
    return createPortal(
      <>
        {meta != null && <span className="flex shrink-0 items-center gap-2 pr-1">{meta}</span>}
        {children != null && <span className="flex shrink-0 items-center gap-2">{children}</span>}
        {actions}
      </>,
      into,
    )
  }
  return (
    <div data-canvas-toolbar="" className={cn(CANVAS_TOOLBAR_CLASS, leading != null && 'pl-1', className)} {...props}>
      {leading}
      {title != null && (
        <span
          className={cn('min-w-0 flex-1 truncate text-xs text-(--color-text)', mono && 'font-mono')}
          // The hint is for a cut title only: a whole one needs none, and a
          // native hint left over a short title lingers over the tab strip.
          onPointerEnter={typeof title === 'string' ? (event) => {
            const node = event.currentTarget
            if (node.scrollWidth > node.clientWidth) node.title = title
            else node.removeAttribute('title')
          } : undefined}
        >
          {title}
        </span>
      )}
      {meta != null && <span className="flex shrink-0 items-center gap-2">{meta}</span>}
      {children}
      {actions != null && <span className="ml-auto flex shrink-0 items-center gap-0.5">{actions}</span>}
    </div>
  )
}
