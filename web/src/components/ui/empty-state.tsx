/**
 * EmptyState: the one placeholder for "nothing here yet" and for a pane that
 * could not load. Words and one action, no icon: a picture above the words
 * says nothing they don't.
 *
 * `title` says what is so, `body` what to do about it. Leave `body` out when
 * it would only repeat the title.
 *
 * It fills its pane and centres. `inline` is the same state inside a list or
 * a settings box: left-aligned where the rows would start, not a heading, and
 * with no padding of its own. The caller sets the inset through `className`.
 */
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface EmptyStateProps {
  title: string
  body?: string
  /** Action slot (e.g. a <Button>). Rendered under the body. */
  action?: ReactNode
  /** Left-aligned, for lists and boxes; the default fills and centres. */
  inline?: boolean
  className?: string
}

export function EmptyState({ title, body, action, inline = false, className }: EmptyStateProps) {
  if (inline) {
    return (
      <div data-empty-state="inline" className={cn('flex flex-col items-start gap-2', className)}>
        <div className="space-y-1">
          <p className="text-xs text-(--color-text) [overflow-wrap:anywhere]">{title}</p>
          {body && <p className="text-xs text-pretty text-(--color-text-muted) [overflow-wrap:anywhere]">{body}</p>}
        </div>
        {action}
      </div>
    )
  }
  return (
    <div data-empty-state="" className={cn('flex h-full items-center justify-center p-8', className)}>
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <div className="space-y-1">
          <h2 className="text-sm text-pretty text-(--color-text) [overflow-wrap:anywhere]">{title}</h2>
          {body && <p className="text-xs leading-relaxed text-pretty text-(--color-text-muted) [overflow-wrap:anywhere]">{body}</p>}
        </div>
        {action}
      </div>
    </div>
  )
}
