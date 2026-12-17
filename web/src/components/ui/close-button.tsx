/**
 * CloseButton — the one × (DESIGN.md → Rulebook 6). One per surface, top
 * right: a ghost icon button with a 14px glyph, named "Close" with the
 * tooltip "Close (Esc)". `icon-sm` (32px) on overlay, dialog and panel
 * headers; `icon-xs` (24px) inside a row or a toast, where the touch floor
 * still widens the target. `shortcut` names another key (a tab's ⌘W) in
 * `aria-keyshortcuts` and after the tooltip's words.
 */
import { X } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button, type ButtonProps } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger, withShortcut } from '@/components/ui/tooltip'
import { getPlatform } from '@/hooks/use-platform'
import type { AppShortcutName } from '@/lib/app-shortcuts'
import { ariaChord, formatChord, type KeyChord } from '@/lib/keyboard/chord'
import { useShortcutHint, type ShortcutHint } from '@/lib/keyboard/hooks'

export interface CloseButtonProps extends Omit<ButtonProps, 'variant' | 'size' | 'children'> {
  size?: 'icon-sm' | 'icon-xs' | 'icon-dense'
  /** Accessible name; say what closes when "Close" alone is unclear ("Remove attachment"). */
  label?: string
  /** Tooltip text; `null` for none (inside a surface that already shows one). */
  tooltip?: ReactNode | null
  /** A key that closes it besides Esc (an app shortcut or a chord); said after a text tooltip. */
  shortcut?: AppShortcutName | KeyChord
}

export function CloseButton({ size = 'icon-sm', label = 'Close', tooltip = 'Close (Esc)', shortcut, type = 'button', ...props }: CloseButtonProps) {
  const shortcutHint = useShortcutHint()
  // The OS never changes while the app runs.
  const { os } = getPlatform()
  const hint: ShortcutHint | null = !shortcut
    ? null
    : typeof shortcut === 'string'
      ? shortcutHint(shortcut)
      : { label: formatChord(shortcut, os), aria: ariaChord(shortcut, os) }
  const tip = hint && typeof tooltip === 'string' ? withShortcut(tooltip, hint.label) : tooltip
  const button = (
    <Button type={type} variant="quiet" size={size} aria-label={label} aria-keyshortcuts={hint?.aria} data-close-button="" {...props}>
      <X size={14} aria-hidden="true" />
    </Button>
  )
  if (tip === null) return button
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  )
}
