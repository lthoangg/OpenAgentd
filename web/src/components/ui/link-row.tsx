/**
 * Rows in a management card (Settings, the phone's Settings index):
 *
 * - `PanelLinkRow` opens a page: a label, an optional hint under it, an
 *   optional count on the right, then a chevron (or the external-link mark
 *   for a page outside the app). A right-hand chevron always means "opens a
 *   page" (design/panels.md).
 * - `DisclosureButton` opens details in place: the chevron sits on the left
 *   and turns as the row folds open; the body goes in a `Collapsible`
 *   (design/motion.md → folds), so every fold in Settings moves the same.
 *
 * - `ShowAllRow` ends a list cut short: it shows the rest in place.
 *
 * They hover with the one quiet wash on a mouse only (a tap would leave it
 * stuck on touch), darken while pressed, and take the app's focus outline,
 * inset so the card does not clip it.
 */
import type { ComponentPropsWithRef, ReactNode } from 'react'
import { ChevronRight, ExternalLink } from 'lucide-react'

import { TEXT } from '@/components/ui/panel-tokens'
import { cn } from '@/lib/utils'

/** The pressable surface every card row shares. */
const CARD_ROW_SURFACE =
  'transition-colors duration-(--motion-instant) pointer-fine:hover:bg-(--color-fill-hover) active:bg-(--bg-key)'

export interface PanelLinkRowProps extends Omit<ComponentPropsWithRef<'button'>, 'children'> {
  label: ReactNode
  hint?: ReactNode
  /** A number or short tally, muted on the right ("3 rules"). */
  count?: ReactNode
  /** A mark before the label (the phone index's icon tiles). */
  leading?: ReactNode
  /** Opens a page outside the app: the external-link mark instead of a chevron. */
  external?: boolean
  /** Extra classes for the label (a skill's mono name). */
  labelClassName?: string
}

export function PanelLinkRow({ label, hint, count, leading, external = false, labelClassName, className, type = 'button', ...props }: PanelLinkRowProps) {
  return (
    <button
      type={type}
      data-focus-ring="inset"
      data-link-row=""
      className={cn('flex min-h-(--phone-row) w-full items-center gap-3 px-3 py-2 text-left md:px-4', CARD_ROW_SURFACE, className)}
      {...props}
    >
      {leading}
      <span className="min-w-0 flex-1">
        <span data-row-label="" className={cn('block truncate', TEXT.label, labelClassName)}>{label}</span>
        {hint && <span className={cn('block line-clamp-2', TEXT.hint)}>{hint}</span>}
      </span>
      {count !== undefined && count !== null && count !== '' && (
        <span data-row-count="" className="shrink-0 text-meta tabular-nums text-(--color-text-muted)">{count}</span>
      )}
      {external
        ? <ExternalLink size={12} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
        : <ChevronRight size={12} aria-hidden="true" className="size-3 shrink-0 text-(--color-text-muted)" />}
    </button>
  )
}

/** The fold chevron: points right when closed, down when open. */
export function FoldChevron({ open, className }: { open: boolean; className?: string }) {
  return (
    <ChevronRight
      size={12}
      aria-hidden="true"
      data-fold-chevron={open ? 'open' : 'closed'}
      className={cn('size-3', 'shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast) ease-(--ease-out)', open && 'rotate-90', className)}
    />
  )
}

export interface DisclosureButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'children'> {
  open: boolean
  /** The id of the Collapsible it opens. */
  controls: string
  children: ReactNode
}

/** A row that folds its details open in place; put the details in `<Collapsible open id={controls}>`. */
export function DisclosureButton({ open, controls, children, className, type = 'button', ...props }: DisclosureButtonProps) {
  return (
    <button
      type={type}
      aria-expanded={open}
      aria-controls={controls}
      data-focus-ring="inset"
      className={cn('flex w-full min-w-0 items-start gap-2 px-4 py-3 text-left', CARD_ROW_SURFACE, className)}
      {...props}
    >
      <FoldChevron open={open} className="mt-0.5" />
      {children}
    </button>
  )
}

/** The last row of a list that shows only its first few; the caller lists every item once it is pressed. */
export function ShowAllRow({ total, controls, onClick }: { total: number; controls: string; onClick: () => void }) {
  return (
    <DisclosureButton open={false} controls={controls} onClick={onClick} className="min-h-11 items-center px-3 md:px-4">
      <span className={TEXT.label}>{`Show all ${total}`}</span>
    </DisclosureButton>
  )
}
