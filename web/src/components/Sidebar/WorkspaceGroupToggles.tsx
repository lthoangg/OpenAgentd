import { Check } from 'lucide-react'

import type { ActionSheetItem } from '@/components/ui/action-sheet'
import { CONTEXT_MENU_ITEM_CLASS, ContextMenuSeparator } from '@/components/ui/menu/context-menu'
import { MENU_LABEL_CLASS } from '@/components/ui/menu/menu-styles'
import { cn } from '@/lib/utils'
import { useSetWorkspaceGroupsMutation, useWorkspaceGroups } from '@/queries/useWorkspaceGroups'
import { groupColor } from './groupColor'

/** A repository's groups and the toggle that saves one at once (a failed save puts it back). */
function useGroupToggles(workspace: string) {
  const { groups, groupIdsByRepo } = useWorkspaceGroups()
  const setGroups = useSetWorkspaceGroupsMutation()
  const tags = groupIdsByRepo.get(workspace) ?? []
  const toggle = (id: string) => {
    const next = tags.includes(id) ? tags.filter((t) => t !== id) : [...tags, id]
    setGroups.mutate({ workspace, groupIds: next })
  }
  return { groups, tags, toggle }
}

function GroupDot({ color }: { color: string }) {
  return <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
}

/**
 * A repository's workspace groups as toggles in its actions menu, plus a way
 * to Settings → Workspaces, where groups are created, briefed and deleted.
 * A toggle saves at once and leaves the menu open, so several groups can be
 * set in one go.
 *
 * Before any group exists the block takes no room: there is nothing to
 * toggle, and the first group is made in Settings → Workspaces. The menu
 * keeps one separator in its place.
 */
export function WorkspaceGroupToggles({ workspace, onManage }: {
  /** Repository path. */
  workspace: string
  onManage: () => void
}) {
  const { groups, tags, toggle } = useGroupToggles(workspace)
  if (groups.length === 0) return <ContextMenuSeparator />
  return (
    <>
      <ContextMenuSeparator />
      <div role="group" aria-label="Groups">
        <div aria-hidden="true" className={MENU_LABEL_CLASS}>Groups</div>
        {groups.map((group) => {
          const checked = tags.includes(group.id)
          return (
            <button
              key={group.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={checked}
              className={CONTEXT_MENU_ITEM_CLASS}
              onClick={() => toggle(group.id)}
            >
              <GroupDot color={groupColor(group)} />
              <span className="min-w-0 flex-1 truncate text-left">{group.name}</span>
              <Check size={12} aria-hidden="true" className={cn('shrink-0', !checked && 'invisible')} />
            </button>
          )
        })}
        <button type="button" role="menuitem" className={CONTEXT_MENU_ITEM_CLASS} onClick={onManage}>
          Manage groups…
        </button>
      </div>
      <ContextMenuSeparator />
    </>
  )
}

/** The same toggles as rows of the phone's workspace sheet (none before a group exists). */
export function useWorkspaceGroupSheetItems(workspace: string | null, onManage: () => void): ActionSheetItem[] {
  const { groups, tags, toggle } = useGroupToggles(workspace ?? '')
  if (!workspace || groups.length === 0) return []
  return [
    ...groups.map((group, index): ActionSheetItem => ({
      id: `group:${group.id}`,
      label: group.name,
      iconNode: <GroupDot color={groupColor(group)} />,
      role: 'checkbox',
      checked: tags.includes(group.id),
      keepOpen: true,
      section: index === 0 ? 'Groups' : undefined,
      run: () => toggle(group.id),
    })),
    { id: 'groups:manage', label: 'Manage groups…', run: onManage },
  ]
}
