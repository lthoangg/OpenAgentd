// Compiles cleanly (checked with the oxc React transform), but the memoized
// code takes the eager bundle over its gzip budget; keep it uncompiled until
// the budget has room.
'use no memo'
/**
 * A workspace row's actions, in words: New chat, Locate folder… (its folder
 * is gone) or Change folder…, Copy path, Create worktree… (a Git
 * repository), its workspace groups, and Hide from sidebar. A context menu on desktop (⋯ or
 * right-click), an action sheet on a phone (long press); Chat's sheet has
 * only New chat.
 */
import type { CodingWorkspaceTreeRepository } from '@/api/types'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
import { workspaceLabel } from '@/utils/workspace'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import {
  CONTEXT_MENU_ITEM_CLASS,
  ContextMenu,
  ContextMenuSeparator,
} from '@/components/ui/menu/context-menu'
import { MenuShortcut } from '@/components/ui/kbd'
import { WorkspaceGroupToggles, useWorkspaceGroupSheetItems } from './WorkspaceGroupToggles'
import { copyText } from '@/lib/copy-text'

/** The relocate entry's label: a gone folder is found again, a present one swapped. */
function relocateLabel(repository: CodingWorkspaceTreeRepository): string {
  return repository.missing ? 'Locate folder…' : 'Change folder…'
}

/** Who a workspace menu is for. ``path`` is the repository; "New session" starts in ``sessionPath``, the checkout its list shows. */
export interface WorkspaceMenuTarget {
  path: string
  sessionPath: string
}

/** What a workspace's menus can do, the same on desktop and phone. */
interface WorkspaceMenuActions {
  workspaceByPath: Map<string, CodingWorkspaceTreeRepository>
  newSessionIn: (path: string) => void
  openRelocate: (path: string) => Promise<void>
  openWorktreeDialog: (path: string) => void
  hideWorkspaceFromSidebar: (path: string) => void
}

export function WorkspaceActionsSheet({
  mobileWorkspaceActions,
  setMobileWorkspaceActions,
  chatName,
  workspaceByPath,
  newSessionIn,
  openRelocate,
  openWorktreeDialog,
  hideWorkspaceFromSidebar,
}: WorkspaceMenuActions & {
  mobileWorkspaceActions: (WorkspaceMenuTarget & { kind: 'main' | 'chat' }) | null
  setMobileWorkspaceActions: (target: null) => void
  chatName: string | undefined
}) {
  const openSettings = useSettingsStore((s) => s.openSettings)
  const target = mobileWorkspaceActions
  const close = () => setMobileWorkspaceActions(null)
  const groupItems = useWorkspaceGroupSheetItems(target?.kind === 'main' ? target.path : null, () => {
    close()
    openSettings('workspaces')
  })
  const title = target?.kind === 'chat'
    ? (chatName ?? 'Chat')
    : target
      ? workspaceLabel(target.path)
      : 'Workspace actions'
  const repository = target?.kind === 'main' ? workspaceByPath.get(target.path) : undefined
  const items: ActionSheetItem[] = !target ? [] : [
    { id: 'new', label: 'New session', run: () => newSessionIn(target.sessionPath) },
    // Chat's root is the home directory: the path is noise there, and there
    // is no repository to act on.
    ...(target.kind === 'chat' ? [] : [{ id: 'copy', label: 'Copy path', run: () => { void copyText(target.path) } }]),
    ...(target.kind !== 'main' ? [] : [
      ...(repository ? [{ id: 'locate', label: relocateLabel(repository), run: () => { void openRelocate(target.path) } }] : []),
      // A folder without Git has no worktrees to make.
      ...(repository?.git !== false ? [{ id: 'worktree', label: 'Create worktree…', run: () => openWorktreeDialog(target.path) }] : []),
      ...groupItems,
      // A phone has no sidebar: the sheet names what goes.
      { id: 'hide', label: 'Hide workspace', separatorBefore: true, run: () => hideWorkspaceFromSidebar(target.path) },
    ]),
  ]
  return <ActionSheet open={target !== null} onClose={close} title={title} items={items} />
}

export function WorkspaceActionsContextMenu({
  desktopWorkspaceActions,
  setDesktopWorkspaceActions,
  activeWorkspace,
  newSessionKeys,
  workspaceByPath,
  newSessionIn,
  openRelocate,
  openWorktreeDialog,
  hideWorkspaceFromSidebar,
}: WorkspaceMenuActions & {
  desktopWorkspaceActions: (WorkspaceMenuTarget & { x: number; y: number }) | null
  setDesktopWorkspaceActions: (target: null) => void
  activeWorkspace: string | null
  /** ``aria-keyshortcuts`` for ⌘N; ``undefined`` when unbound. */
  newSessionKeys: string | undefined
}) {
  const shortcut = useShortcutLabel()
  const openSettings = useSettingsStore((s) => s.openSettings)
  if (!desktopWorkspaceActions) return null
  const repository = workspaceByPath.get(desktopWorkspaceActions.path)
  return (
    <ContextMenu
      at={desktopWorkspaceActions}
      label={`Actions for ${workspaceLabel(desktopWorkspaceActions.path)}`}
      onDismiss={() => setDesktopWorkspaceActions(null)}
      className="min-w-48"
    >
        <button
          type="button"
          role="menuitem"
          className={CONTEXT_MENU_ITEM_CLASS}
          // ⌘N starts a session in the workspace on screen: the key and the
          // entry agree only for that one, so only its menu shows the key.
          aria-keyshortcuts={desktopWorkspaceActions.sessionPath === activeWorkspace ? newSessionKeys : undefined}
          onClick={() => {
            const action = desktopWorkspaceActions
            setDesktopWorkspaceActions(null)
            newSessionIn(action.sessionPath)
          }}
        >
          <span className="min-w-0 flex-1 truncate">New session</span>
          {desktopWorkspaceActions.sessionPath === activeWorkspace && (
            <MenuShortcut>{shortcut('newSession')}</MenuShortcut>
          )}
        </button>
        <ContextMenuSeparator />
        {repository && (
          <button
            type="button"
            role="menuitem"
            data-sidebar-locate=""
            className={CONTEXT_MENU_ITEM_CLASS}
            onClick={() => {
              const action = desktopWorkspaceActions
              setDesktopWorkspaceActions(null)
              void openRelocate(action.path)
            }}
          >
            {relocateLabel(repository)}
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className={CONTEXT_MENU_ITEM_CLASS}
          onClick={() => {
            const action = desktopWorkspaceActions
            setDesktopWorkspaceActions(null)
            void copyText(action.path)
          }}
        >
          Copy path
        </button>
        {/* A folder without Git has no worktrees to make. */}
        {repository?.git !== false && (
        <button
          type="button"
          role="menuitem"
          className={CONTEXT_MENU_ITEM_CLASS}
          onClick={() => {
            const action = desktopWorkspaceActions
            setDesktopWorkspaceActions(null)
            openWorktreeDialog(action.path)
          }}
        >
          Create worktree…
        </button>
        )}
        <WorkspaceGroupToggles
          workspace={desktopWorkspaceActions.path}
          onManage={() => {
            setDesktopWorkspaceActions(null)
            openSettings('workspaces')
          }}
        />
        <button
          type="button"
          role="menuitem"
          className={CONTEXT_MENU_ITEM_CLASS}
          onClick={() => {
            const action = desktopWorkspaceActions
            setDesktopWorkspaceActions(null)
            hideWorkspaceFromSidebar(action.path)
          }}
        >
          Hide from sidebar
        </button>
    </ContextMenu>
  )
}
