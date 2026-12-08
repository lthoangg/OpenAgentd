/**
 * Button — OpenAgentd's own primitive (design/redesign.md → Stage parts).
 *
 * Four kinds and a link, fills not borders (DESIGN.md → Components):
 *   primary    the one main action: a solid accent fill (Bark on paper).
 *   secondary  every other action: the keycap wash.
 *   quiet      text only until hovered: toolbars, rows, icon buttons.
 *   danger     an action that deletes or stops: error text on its soft wash.
 *   link       an inline link-looking action.
 * No variant draws a border, so nothing nests a ring inside a ring. Keyboard
 * focus is the global outline (index.css), never a ring of its own.
 *
 * `pending` shows a spinner before the label, keeps the width, and turns the
 * button off with `aria-busy`, so one press runs one action.
 *
 * No Radix, no base-ui, no cva. Plain <button> + variant maps + CSS tokens.
 */
import { type ComponentPropsWithRef } from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

// ─── Variant maps ─────────────────────────────────────────────────────────────

const BASE = [
  'inline-flex shrink-0 items-center justify-center gap-1.5',
  'whitespace-nowrap select-none cursor-pointer',
  'transition-[color,background-color,opacity] duration-(--motion-instant) ease-(--ease-in-out)',
  'disabled:cursor-not-allowed disabled:opacity-50',
  '[&_svg]:pointer-events-none [&_svg]:shrink-0',
  "[&_svg:not([class*='size-'])]:size-3.5",
].join(' ')

// Hover steps half way to a chosen fill (--color-fill-key-hover), so a hovered
// button never looks picked; a press steps on to the border tone.
const KEY_HOVER = 'hover:bg-(--color-fill-key-hover) active:bg-(--color-border-subtle) dark:active:bg-(--color-border)'

const VARIANT = {
  primary: [
    'bg-(--color-accent)',
    'text-(--color-text-on-accent)',
    'hover:bg-(--color-accent)/90',
    'active:bg-(--color-accent)/80',
  ].join(' '),
  secondary: [
    'bg-(--bg-key)',
    'text-(--color-text)',
    KEY_HOVER,
  ].join(' '),
  quiet: [
    'bg-transparent',
    'text-(--color-text-muted)',
    'hover:bg-(--color-fill-hover) hover:text-(--color-text)',
    'active:bg-(--bg-key)',
  ].join(' '),
  danger: [
    'bg-(--color-error-subtle)',
    'text-(--color-error)',
    'hover:bg-(--color-error)/20',
    'active:bg-(--color-error)/25',
  ].join(' '),
  link: [
    'bg-transparent',
    'text-(--color-text) underline decoration-(--color-border-strong) underline-offset-4',
    'hover:decoration-current',
  ].join(' '),
} as const

// Corners follow the Stage shape (design/redesign.md → Stage shape and
// depth): 10px on controls (--radius-control), 8px on the 24px ones, whose
// height a 10px corner would nearly round off.
const SIZE = {
  xs:       'h-6 px-2 text-meta rounded-md gap-1',
  trigger:  'px-2 py-1 text-xs rounded-control gap-1.5',
  sm:       'h-8 px-2.5 text-xs rounded-control',
  default:  'h-9 px-3 text-xs rounded-control',
  lg:       'h-10 px-4 text-sm rounded-control',
  icon:     'size-9 p-0 rounded-control',
  'icon-xs':'size-6 p-0 rounded-md',
  'icon-sm':'size-8 p-0 rounded-control',
  // 28px desktop-dense icon action (panel headers, detail panes). Touch still
  // gets the 36px coarse-pointer floor like every other Button (index.css).
  'icon-dense': 'size-7 p-0 rounded-control',
  // A link inside a sentence (variant="link"): no box of its own, the
  // sentence's own size, and a touch area around it instead of the touch
  // floor, which would stretch the line (index.css).
  inline:   'relative touch-hit h-auto p-0 align-baseline',
} as const

// ─── buttonVariants helper (kept for external consumers) ─────────────────────

interface ButtonVariantOptions {
  variant?: keyof typeof VARIANT | null
  size?: keyof typeof SIZE | null
  className?: string
}

function buttonVariants({ variant = 'secondary', size = 'default', className }: ButtonVariantOptions = {}): string {
  return cn(BASE, VARIANT[variant ?? 'secondary'], SIZE[size ?? 'default'], className)
}

// ─── Component ────────────────────────────────────────────────────────────────

interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: keyof typeof VARIANT
  size?: keyof typeof SIZE
  /** Working on its action: a spinner before the label, off until it is done. */
  pending?: boolean
}

function Button({ className, variant = 'secondary', size = 'default', pending = false, disabled, children, ref, ...props }: ButtonProps) {
  return (
    <button
      ref={ref}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      {...props}
    >
      {pending && <Loader2 data-button-spinner="" size={13} aria-hidden="true" className="animate-spin" />}
      {children}
    </button>
  )
}

export { Button, buttonVariants }
export type { ButtonProps }
export type ButtonVariant = keyof typeof VARIANT
