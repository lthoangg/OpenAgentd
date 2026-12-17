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
 * differently, e.g. a toggle named "Canvas" tipped "Show canvas"); a
 * disabled button's tooltip says `disabledReason` instead. `pressed` marks an on/off tool.
 * `shortcut` is the key that does the same: it becomes `aria-keyshortcuts`
 * and the tip reads "Show canvas (⌘D)", spelled for the platform;
 * `tooltipNote` follows it ("… · 3 changed files").
 * `tip="title"` uses the app's title layer instead of a Tooltip, for rows
 * repeated many times (a Tooltip each is costly there).
 */
import type { ReactNode } from 'react'

import { Button, type ButtonProps } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger, withShortcut } from '@/components/ui/tooltip'
import { getPlatform } from '@/hooks/use-platform'
import type { AppShortcutName } from '@/lib/app-shortcuts'
import { ariaChord, formatChord, type KeyChord } from '@/lib/keyboard/chord'
import { useShortcutHint, type ShortcutHint } from '@/lib/keyboard/hooks'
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
  /** The tooltip's words when they differ from the name (a toggle's action). */
  tooltip?: string
  /** The key that does the same thing: an app shortcut (follows the keymap) or a chord. Named in `aria-keyshortcuts` and the tip. */
  shortcut?: AppShortcutName | KeyChord
  /** Said after the name and key in the tip (a count, a state). */
  tooltipNote?: string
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
  shortcut,
  tooltipNote,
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
  const shortcutHint = useShortcutHint()
  // The OS never changes while the app runs.
  const { os } = getPlatform()
  const reason = disabled ? disabledReason : undefined
  const hint: ShortcutHint | null = !shortcut
    ? null
    : typeof shortcut === 'string'
      ? shortcutHint(shortcut)
      : { label: formatChord(shortcut, os), aria: ariaChord(shortcut, os) }
  const tipText = reason ?? withShortcut(tooltip ?? label, hint?.label, tooltipNote)
  const button = (
    <Button
      type="button"
      variant={variant}
      size={SIZE[size].button}
      aria-label={label}
      aria-description={reason}
      aria-pressed={pressed}
      aria-keyshortcuts={hint?.aria}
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
