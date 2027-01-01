/**
 * The first-run cards' frame (connect a model, You're set) and its one row:
 * what it is, one muted line about it, and its button at the end. Hairlines
 * part the rows; nothing in the card is boxed again.
 */
import type { ReactNode } from 'react'

export function SetupCard({ label, title, children, ...rest }: {
  /** The card's accessible name. */
  label: string
  title: string
  children: ReactNode
  'data-testid'?: string
}) {
  return (
    <section aria-label={label} className="w-full rounded-surface border border-(--color-border-subtle) bg-(--bg-card) p-4 text-left" {...rest}>
      <h2 className="text-sm font-semibold text-(--color-text)">{title}</h2>
      {children}
    </section>
  )
}

export function SetupRow({ title, detail, error, children, ...rest }: {
  title: string
  detail: ReactNode
  /** What went wrong the last time its button was pressed. */
  error?: string | null
  /** The row's button, or a few. */
  children?: ReactNode
  'data-testid'?: string
}) {
  return (
    <li className="flex min-h-12 items-center gap-3 py-2" {...rest}>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-(--color-text) [overflow-wrap:anywhere]">{title}</p>
        <div className="text-xs text-(--color-text-muted)">{detail}</div>
        {error && <p role="alert" className="text-xs text-(--color-error)">{error}</p>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{children}</div>}
    </li>
  )
}
