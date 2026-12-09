/**
 * EmptyState — canonical placeholder for "nothing here yet" and simple
 * error/empty panes. One primitive so blank states look identical across
 * the app (Nielsen heuristic 4 — consistency) instead of being hand-rolled
 * per feature.
 *
 * Layout: optional centred icon chip · title · body · optional action slot ·
 * optional tips list. Pass `tone="error"` to tint the icon chip for failure states.
 *
 * `compact` is the same state at row scale, for dense lists and inline panes
 * (the sidebar, a popover, a small card): a left-aligned 12px icon (a row's
 * icon size) beside a `text-xs` title, with the body and action beneath, and
 * no centring, chip box or padding of its own. The caller sets the inset
 * through `className`.
 *
 * Zero external deps — matches the house rule for `components/ui/`.
 */
import type { LucideIcon } from 'lucide-react'
import { isValidElement, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface EmptyStateProps {
  /**
   * Chip content. Pass a Lucide component (the common case) or an already
   * rendered node — brand art, a custom glyph — when the state needs a mark
   * rather than an icon. Omit it for a text-only state.
   */
  icon?: LucideIcon | ReactNode
  title: string
  body?: string
  /** Action slot (e.g. a <Button>). Rendered under the body. */
  action?: ReactNode
  /** Optional short tips, each on its own row inside a bordered card. */
  tips?: readonly string[]
  /** `error` tints the icon chip red for failure states. */
  tone?: 'muted' | 'error'
  /** Fill and centre within the parent (default). Set false to render inline. */
  fill?: boolean
  /** Row-scale layout for dense lists and inline panes; ignores `fill` and `tips`. */
  compact?: boolean
  className?: string
}

/**
 * The chip hosts either an element the caller rendered or a component to
 * instantiate at the primitive's icon size. `isValidElement` tells them apart:
 * lucide-react exports forwardRef objects, which are not valid elements.
 */
function EmptyStateIcon({ icon, tone, compact = false }: { icon: EmptyStateProps['icon']; tone: 'muted' | 'error'; compact?: boolean }) {
  if (icon == null) return null
  if (isValidElement(icon)) return icon
  const IconComponent = icon as LucideIcon
  return (
    <IconComponent
      // 20px illustration in the chip; the compact form's icon is a 12px row glyph.
      size={compact ? 12 : 20}
      aria-hidden="true"
      className={cn(compact && 'shrink-0', tone === 'error' ? 'text-(--color-error)' : 'text-(--color-text-muted)')}
    />
  )
}

export function EmptyState({
  icon,
  title,
  body,
  action,
  tips,
  tone = 'muted',
  fill = true,
  compact = false,
  className,
}: EmptyStateProps) {
  if (compact) {
    return (
      <div data-empty-state="compact" className={cn('flex flex-col items-start gap-1.5', className)}>
        <div className="flex min-w-0 items-center gap-1.5">
          <EmptyStateIcon icon={icon} tone={tone} compact />
          <p className="min-w-0 text-xs text-(--color-text-2) [overflow-wrap:anywhere]">{title}</p>
        </div>
        {body && <p className="text-meta text-(--color-text-muted) [overflow-wrap:anywhere]">{body}</p>}
        {action}
      </div>
    )
  }
  return (
    <div className={cn(fill && 'flex h-full items-center justify-center p-10', className)}>
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        {icon != null && (
          <div
            className={cn(
              'flex h-12 w-12 items-center justify-center rounded-surface',
              tone === 'error' ? 'bg-(--color-error-subtle)' : 'bg-(--bg-key)',
            )}
          >
            <EmptyStateIcon icon={icon} tone={tone} />
          </div>
        )}
        <div className="space-y-1.5">
          <h2 className="text-sm font-semibold text-(--color-text)">{title}</h2>
          {body && <p className="text-xs leading-relaxed text-pretty text-(--color-text-muted)">{body}</p>}
        </div>
        {action}
        {tips && tips.length > 0 && (
          <ul className="mt-2 w-full space-y-1.5 rounded-surface border border-(--color-border-subtle) bg-(--bg-card) p-3 text-left text-xs text-(--color-text-muted)">
            {tips.map((tip, i) => (
              <li key={i} className="flex gap-2">
                <span aria-hidden="true">•</span>
                <span>{tip}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
