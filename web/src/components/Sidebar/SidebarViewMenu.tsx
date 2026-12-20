import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { CONTEXT_MENU_ITEM_CLASS, ContextMenu, ContextMenuSeparator } from '@/components/ui/menu/context-menu'
import { useSidebarViewStore } from '@/stores/useSidebarViewStore'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { useIsPhone } from '@/hooks/use-is-phone'
import { MenuShortcut } from '@/components/ui/kbd'

function CheckItem({
  role,
  checked,
  onSelect,
  children,
}: {
  role: 'menuitemradio' | 'menuitemcheckbox'
  checked: boolean
  onSelect: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      className={`${CONTEXT_MENU_ITEM_CLASS} ${checked ? 'text-(--color-text)' : ''}`}
      onClick={(event) => {
        // The menu stays open after a choice. WebKit does not focus a
        // clicked button, so keep focus here for the arrows and Escape.
        event.currentTarget.focus({ preventScroll: true })
        onSelect()
      }}
    >
      <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
        {checked && <Check size={12} />}
      </span>
      {children}
    </button>
  )
}

function ActionItem({ onSelect, shortcut, children }: { onSelect: () => void; shortcut?: string; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" className={CONTEXT_MENU_ITEM_CLASS} onClick={onSelect}>
      <span className="size-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <MenuShortcut>{shortcut}</MenuShortcut>}
    </button>
  )
}

/**
 * The sidebar's View options: whether rows show their age and place. Workspace
 * groups are sections of the Workspace view itself, folded there. The view
 * itself (Workspace or Status) is the switch in the section header. Choices apply at once and the menu stays open,
 * so several can be changed in one visit; Escape or a click outside closes
 * it and focus returns to the trigger.
 */
export function SidebarViewMenu({
  at,
  onCollapseAll,
  onOpenFolder,
  onDismiss,
}: {
  at: { x: number; y: number }
  /** Folds every workspace (Workspace view only). */
  onCollapseAll?: () => void
  /** Adds a folder to the sidebar. */
  onOpenFolder?: () => void
  onDismiss: () => void
}) {
  const shortcut = useShortcutLabel()
  const storedShowDetails = useSidebarViewStore((s) => s.showDetails)
  const setShowDetails = useSidebarViewStore((s) => s.setShowDetails)
  const reset = useSidebarViewStore((s) => s.reset)
  const isPhone = useIsPhone()

  // A phone gets an action sheet. Details are always shown there.
  if (isPhone) {
    const items: ActionSheetItem[] = [
      ...(onCollapseAll ? [{ id: 'collapse', label: 'Collapse all workspaces', run: onCollapseAll }] : []),
      ...(onOpenFolder ? [{ id: 'open', label: 'Open workspace…', run: onOpenFolder }] : []),
      { id: 'reset', label: 'Reset to defaults', separatorBefore: true, run: reset },
    ]
    return (
      <ActionSheet open onClose={onDismiss} title="View options" items={items} />
    )
  }

  return (
    <ContextMenu at={at} label="View options" onDismiss={onDismiss} className="min-w-48">
      <CheckItem role="menuitemcheckbox" checked={storedShowDetails} onSelect={() => setShowDetails(!storedShowDetails)}>
        Show details
      </CheckItem>
      <ContextMenuSeparator />
      {onCollapseAll && <ActionItem onSelect={() => { onCollapseAll(); onDismiss() }}>Collapse all workspaces</ActionItem>}
      {onOpenFolder && (
        <ActionItem shortcut={shortcut('openWorkspace')} onSelect={() => { onDismiss(); onOpenFolder() }}>
          Open workspace…
        </ActionItem>
      )}
      {(onCollapseAll || onOpenFolder) && <ContextMenuSeparator />}
      <button
        type="button"
        role="menuitem"
        className={CONTEXT_MENU_ITEM_CLASS}
        onClick={() => {
          reset()
          onDismiss()
        }}
      >
        <span className="size-3 shrink-0" aria-hidden="true" />
        Reset to defaults
      </button>
    </ContextMenu>
  )
}
