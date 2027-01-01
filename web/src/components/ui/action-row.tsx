/**
 * ActionRow — commit and cancel buttons outside a dialog (an inline form,
 * the settings save bar) in the host OS's order, the same rule as
 * DialogFooter (DESIGN.md → Overlays & Dialogs). Write Cancel first and the
 * action last; Windows shows the action first by reversing the row. On a
 * phone the buttons fill the row, so one that wraps alone is as wide as it.
 */
import type { ComponentPropsWithRef } from 'react'

import { getPlatform } from '@/hooks/use-platform'
import { cn } from '@/lib/utils'

export function ActionRow({ align = 'start', className, ...props }: ComponentPropsWithRef<'div'> & {
  /** Which end of the line the buttons sit at. */
  align?: 'start' | 'end'
}) {
  const primaryFirst = getPlatform().os === 'windows'
  // A reversed row's main axis starts at the right edge, so the justify flips.
  const atEnd = align === 'end' ? !primaryFirst : primaryFirst
  return (
    <div
      data-button-order={primaryFirst ? 'primary-first' : 'cancel-first'}
      className={cn('flex flex-wrap items-center gap-2 phone:*:flex-auto', primaryFirst && 'flex-row-reverse', atEnd ? 'justify-end' : 'justify-start', className)}
      {...props}
    />
  )
}
