/**
 * Stat — one labelled number in a strip of them (Usage's overview, an
 * automation's runs). A grid of cells divided by hairlines inside one
 * rounded surface: the label above in the meta size, the value under it,
 * and an optional detail line. Every strip of numbers in the app draws this,
 * so they read as one kind of thing.
 *
 * `StatGrid` is the `<dl>`; each `Stat` groups its `<dt>` and `<dd>`s in a
 * `<div>`, which HTML allows inside a description list.
 */
import type { ComponentPropsWithRef, ReactNode } from 'react'

import { cn } from '@/lib/utils'

export function StatGrid({ className, children, ...props }: ComponentPropsWithRef<'dl'>) {
  return (
    <dl
      data-stat-grid=""
      className={cn('grid gap-px overflow-hidden rounded-surface border border-(--color-border-subtle) bg-(--color-border-subtle)', className)}
      {...props}
    >
      {children}
    </dl>
  )
}

export function Stat({
  label,
  children,
  detail,
  detailTone = 'muted',
  title,
  className,
}: {
  label: ReactNode
  /** The value: words or a number the caller styles (a number is mono and tabular). */
  children: ReactNode
  /** One line under the value. */
  detail?: ReactNode
  detailTone?: 'muted' | 'error'
  /** A hint for the whole cell (an exact date behind a relative one). */
  title?: string
  className?: string
}) {
  return (
    <div data-stat="" title={title} className={cn('flex min-w-0 flex-col gap-0.5 bg-(--bg-card) px-3 py-2.5', className)}>
      <dt className="text-meta text-(--color-text-muted)">{label}</dt>
      <dd className="min-w-0 text-(--color-text)">{children}</dd>
      {detail != null && (
        <dd
          className={cn(
            'flex flex-wrap gap-x-2 text-meta leading-snug',
            detailTone === 'error' ? 'text-(--color-error)' : 'text-(--color-text-subtle)',
          )}
        >
          {detail}
        </dd>
      )}
    </div>
  )
}
