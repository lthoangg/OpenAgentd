/**
 * IconButton — the one button with a glyph and no words (design/redesign.md
 * → Stage parts: Icon button). The sidebar header, the canvas toolbar, find
 * bars, row actions and phone bars all draw this, so one glyph size, one
 * corner and one hover hold across the app.
 *
 * Sizes: `sm` 28px (toolbars, headers, find bars; the default), `xs` 24px
 * (inside a row), `md` 32px (a bar beside 32px controls). Touch gets
 * Button's floor (index.css). The glyph is 14px (12px at `xs`) whatever size
 * the caller drew it at.
 *
 * `label` is its accessible name and its tooltip (`tooltip` words the tip
 * differently, e.g. a toggle named "Canvas" tipped "Show canvas (⌘D)"); a
 * disabled button's tooltip says `disabledReason` instead. `pressed` marks an on/off tool.
 * `tip="title"` uses the app's title layer instead of a Tooltip, for rows
 * repeated many times (a Tooltip each is costly there).
 */
import type { ReactNode } from 'react'

import { Button, type ButtonProps } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const SIZE = {
  xs: { button: 'icon-xs', glyph: "[&_svg:not([class*='size-'])]:size-3" },
  sm: { button: 'icon-dense', glyph: '' },
  md: { button: 'icon-sm', glyph: '' },
} as const

export interface IconButtonProps extends Omit<ButtonProps, 'size' | 'children' | 'aria-label'> {
  /** What it does, as words: its name and its tooltip. */
  label: string
  children: ReactNode
  size?: keyof typeof SIZE
  /** The tooltip's words when they differ from the name (a toggle's action and key). */
  tooltip?: string
  /** Why it is off; the tooltip says this while it is. */
  disabledReason?: string
  /** An on/off tool: `aria-pressed` and the chosen wash while on. */
  pressed?: boolean
  /** `tooltip` (default), `title` for the light title layer, or `none` when the words show next to it. */
  tip?: 'tooltip' | 'title' | 'none'
  tooltipSide?: 'top' | 'bottom' | 'left' | 'right'
}

export function IconButton({
  label,
  tooltip,
  children,
  size = 'sm',
  variant = 'quiet',
  disabledReason,
  pressed,
  tip = 'tooltip',
  tooltipSide = 'bottom',
  className,
  disabled,
  ...props
}: IconButtonProps) {
  const reason = disabled ? disabledReason : undefined
  const tipText = reason ?? tooltip ?? label
  const button = (
    <Button
      type="button"
      variant={variant}
      size={SIZE[size].button}
      aria-label={label}
      aria-description={reason}
      aria-pressed={pressed}
      title={tip === 'title' ? tipText : undefined}
      disabled={disabled}
      data-icon-button=""
      className={cn(SIZE[size].glyph, pressed && 'bg-(--bg-key) text-(--color-text)', className)}
      {...props}
    >
      {children}
    </Button>
  )
  if (tip !== 'tooltip') return button
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent side={tooltipSide}>{tipText}</TooltipContent>
    </Tooltip>
  )
}
