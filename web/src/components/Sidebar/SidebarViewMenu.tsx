import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { CONTEXT_MENU_ITEM_CLASS, ContextMenu, ContextMenuSeparator } from '@/components/ui/menu/context-menu'
import {
  SIDEBAR_GROUP_BY,
  useSidebarViewStore,
} from '@/stores/useSidebarViewStore'
import type { WorkspaceGroup } from '@/api/types'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { MENU_LABEL_CLASS } from '@/components/ui/menu/menu-styles'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useIsPhone } from '@/hooks/use-is-phone'
import { groupColor } from './groupColor'
import { MenuShortcut } from '@/components/ui/kbd'

function GroupDot({ color }: { color: string }) {
  return <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
}

function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div aria-hidden="true" className={MENU_LABEL_CLASS}>{label}</div>
      {children}
    </div>
  )
}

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
 * The sidebar's View options: how sessions group, and whether rows
 * show their age and place; in Workspace view, which workspace group's
 * repositories to show. Choices apply at once and the menu stays open,
 * so several can be changed in one visit; Escape or a click outside closes
 * it and focus returns to the trigger.
 */
export function SidebarViewMenu({
  at,
  workspaceGroups: groups = [],
  onCollapseAll,
  onOpenFolder,
  onDismiss,
}: {
  at: { x: number; y: number }
  /** Groups the Workspace view can be narrowed to. */
  workspaceGroups?: readonly WorkspaceGroup[]
  /** Folds every workspace (Workspace view only). */
  onCollapseAll?: () => void
  /** Adds a folder to the sidebar. */
  onOpenFolder?: () => void
  onDismiss: () => void
}) {
  const groupBy = useSidebarViewStore((s) => s.groupBy)
  const { os } = usePlatform()
  const storedShowDetails = useSidebarViewStore((s) => s.showDetails)
  const groupFilter = useSidebarViewStore((s) => s.groupFilter)
  const setGroupBy = useSidebarViewStore((s) => s.setGroupBy)
  const setShowDetails = useSidebarViewStore((s) => s.setShowDetails)
  const setGroupFilter = useSidebarViewStore((s) => s.setGroupFilter)
  const reset = useSidebarViewStore((s) => s.reset)
  const activeFilter = groups.some((g) => g.id === groupFilter) ? groupFilter : null
  const isPhone = useIsPhone()

  // A phone gets a sheet (mockup J8): Group by as a segmented control, the
  // actions as full-width rows under it. Details are always shown there.
  // A phone gets an action sheet: Group by as a segmented control over the
  // rows. Details are always shown there.
  if (isPhone) {
    const items: ActionSheetItem[] = [
      ...(groupBy === 'project' && groups.length > 0
        ? [{ id: null, name: 'All workspaces' } as const, ...groups].map((group, index): ActionSheetItem => ({
            id: `group:${group.id ?? 'all'}`,
            label: group.name,
            iconNode: group.id !== null ? <GroupDot color={groupColor(group as WorkspaceGroup)} /> : undefined,
            role: 'radio',
            checked: activeFilter === group.id,
            keepOpen: true,
            section: index === 0 ? 'Workspace group' : undefined,
            run: () => setGroupFilter(group.id),
          }))
        : []),
      ...(onCollapseAll ? [{ id: 'collapse', label: 'Collapse all workspaces', separatorBefore: true, run: onCollapseAll }] : []),
      ...(onOpenFolder ? [{ id: 'open', label: 'Open workspace…', separatorBefore: !onCollapseAll, run: onOpenFolder }] : []),
      { id: 'reset', label: 'Reset to defaults', separatorBefore: !onCollapseAll && !onOpenFolder, run: reset },
    ]
    return (
      <ActionSheet open onClose={onDismiss} title="View options" items={items}>
        <SegmentedControl
          label="Group by"
          fill
          value={groupBy}
          onChange={setGroupBy}
          options={SIDEBAR_GROUP_BY.map((option) => ({ value: option.value, label: option.label }))}
        />
      </ActionSheet>
    )
  }

  return (
    <ContextMenu at={at} label="View options" onDismiss={onDismiss} className="min-w-48">
      <MenuGroup label="Group by">
        {SIDEBAR_GROUP_BY.map((option) => (
          <CheckItem key={option.value} role="menuitemradio" checked={groupBy === option.value} onSelect={() => setGroupBy(option.value)}>
            {option.label}
          </CheckItem>
        ))}
      </MenuGroup>
      <ContextMenuSeparator />
      {groupBy === 'project' && groups.length > 0 && (
        <>
          <MenuGroup label="Workspace group">
            <CheckItem role="menuitemradio" checked={activeFilter === null} onSelect={() => setGroupFilter(null)}>
              All workspaces
            </CheckItem>
            {groups.map((group) => (
              <CheckItem key={group.id} role="menuitemradio" checked={activeFilter === group.id} onSelect={() => setGroupFilter(group.id)}>
                <GroupDot color={groupColor(group)} />
                <span className="truncate">{group.name}</span>
              </CheckItem>
            ))}
          </MenuGroup>
          <ContextMenuSeparator />
        </>
      )}
      <CheckItem role="menuitemcheckbox" checked={storedShowDetails} onSelect={() => setShowDetails(!storedShowDetails)}>
        Show details
      </CheckItem>
      <ContextMenuSeparator />
      {onCollapseAll && <ActionItem onSelect={() => { onCollapseAll(); onDismiss() }}>Collapse all workspaces</ActionItem>}
      {onOpenFolder && (
        <ActionItem shortcut={shortcutLabel(APP_SHORTCUTS.openWorkspace, os)} onSelect={() => { onDismiss(); onOpenFolder() }}>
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
