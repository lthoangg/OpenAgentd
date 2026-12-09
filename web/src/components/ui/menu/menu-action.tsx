/**
 * MenuAction — one row of a ContextMenu that runs something: words only
 * (design/redesign.md → menus are text, no icons), the key at the end when
 * it has one, and the danger tone for an action that loses work. A press
 * closes the menu first and then runs, so what it opens (a dialog, a rename
 * field) is not dismissed with it. Every hand-written menu row in the
 * canvas used to repeat that dismiss-then-run; this is the one copy.
 */
import type { ReactNode } from 'react'

import { CONTEXT_MENU_ITEM_CLASS, CONTEXT_MENU_ITEM_DANGER_CLASS } from '@/components/ui/menu/context-menu'
import { MenuShortcut } from '@/components/ui/kbd'
import { cn } from '@/lib/utils'

export function MenuAction({
  onDismiss,
  onSelect,
  children,
  shortcut,
  danger = false,
  disabled = false,
  className,
}: {
  /** Closes the menu; called before `onSelect`. */
  onDismiss: () => void
  onSelect: () => void
  children: ReactNode
  /** The key that does the same, spelled for the platform. */
  shortcut?: string
  /** Loses work (Discard, Undo commit): the error tone. */
  danger?: boolean
  disabled?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      className={cn(danger ? CONTEXT_MENU_ITEM_DANGER_CLASS : CONTEXT_MENU_ITEM_CLASS, className)}
      onClick={() => {
        onDismiss()
        onSelect()
      }}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <MenuShortcut>{shortcut}</MenuShortcut>}
    </button>
  )
}
