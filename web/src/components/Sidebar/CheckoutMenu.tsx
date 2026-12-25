/**
 * Which checkouts a repository row lists. A repository lists the sessions
 * of all its checkouts (its own folder and each worktree) unless the user
 * picked one from the row's worktree chip; that menu (a context menu on
 * desktop, a sheet on touch) also holds the selected worktree's actions.
 */
import type { ReactNode } from 'react'
import { Fragment, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { setCodingWorkspaceVisibility } from '@/api/client'
import type { SessionResponse, WorktreeInfo } from '@/api/types'
import { failureToast } from '@/lib/failure-toast'
import { sessionWorking } from '@/lib/active-sessions'
import { queryKeys } from '@/queries/keys'
import { useToastStore } from '@/stores/useToastStore'
import { workspaceLabel } from '@/utils/workspace'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { Chip } from '@/components/ui/chip'
import { MENU_LABEL_CLASS } from '@/components/ui/menu/menu-styles'
import {
  CONTEXT_MENU_ITEM_CLASS,
  CONTEXT_MENU_ITEM_DANGER_CLASS,
  ContextMenu,
  ContextMenuSeparator,
} from '@/components/ui/menu/context-menu'
import type { repositoryCheckouts } from './helpers'
import { MissingBadge } from './MissingBadge'
import type { WorktreeActions } from './useWorktreeActions'
import { isRemoving } from './worktree-removal-state'

/**
 * Repository path → the checkout its list shows. Opening a session the
 * filter hides drops the filter.
 */
export function useCheckoutFilter({
  currentSessionId,
  activeWorkspace,
  activeWorktreeSource,
}: {
  currentSessionId?: string
  activeWorkspace: string | null
  activeWorktreeSource: string | null | undefined
}) {
  // Compiles cleanly (checked with the oxc React transform), but the memoized
  // code takes the eager bundle over its gzip budget; keep it uncompiled
  // until the budget has room.
  'use no memo'
  // Repository path → the one checkout its list shows (its own path or a
  // worktree's). Absent means every checkout.
  const [checkoutFilter, setCheckoutFilter] = useState<Record<string, string>>({})

  // Opening a session its repository's checkout filter hides (from Needs
  // you, search, another window) shows every checkout again. Picking a
  // filter never moves the current session, so that choice sticks.
  useEffect(() => {
    if (!activeWorkspace) return
    const repository = activeWorktreeSource ?? activeWorkspace
    setCheckoutFilter((current) => {
      const selected = current[repository]
      if (selected === undefined || selected === activeWorkspace) return current
      const next = { ...current }
      delete next[repository]
      return next
    })
  }, [currentSessionId, activeWorkspace, activeWorktreeSource])

  const selectCheckout = (repository: string, checkout: string | null) => {
    setCheckoutFilter((current) => {
      const next = { ...current }
      if (checkout === null) delete next[repository]
      else next[repository] = checkout
      return next
    })
  }
  return { checkoutFilter, selectCheckout }
}

/** One pick-one row of a repository's checkout menu. */
function CheckoutMenuItem({ checked, title, onSelect, children }: { checked: boolean; title?: string; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      title={title}
      className={`${CONTEXT_MENU_ITEM_CLASS} ${checked ? 'text-(--color-text)' : ''}`}
      onClick={onSelect}
    >
      <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden="true">
        {checked && <Check size={12} />}
      </span>
      {children}
    </button>
  )
}

/** The touch sheet's rows: which checkouts to list, then the selected worktree's actions. */
function checkoutSheetItems({
  repo,
  repository,
  worktree,
  sessionsByWorkspace,
  removing,
  selectCheckout,
  openWorktreeDialog,
  handleWorktreeEdit,
  setRemoveWorktreeTarget,
  hideCheckout,
}: {
  repo: string
  repository: ReturnType<typeof repositoryCheckouts>
  worktree: WorktreeInfo | null
  sessionsByWorkspace: Map<string, SessionResponse[]>
  removing: boolean
  selectCheckout: (repository: string, checkout: string | null) => void
  openWorktreeDialog: (path: string) => void
  handleWorktreeEdit: (worktree: WorktreeInfo) => void
  setRemoveWorktreeTarget: (worktree: WorktreeInfo) => void
  hideCheckout: (path: string) => void
}): ActionSheetItem[] {
  const checkouts = [
    { path: null as string | null, name: 'Workspace and worktrees', kind: '', counted: repository.allPaths },
    { path: repo as string | null, name: 'Main workspace', kind: '', counted: [repo] },
    ...repository.worktrees.map((w) => ({
      path: w.path as string | null,
      name: w.name,
      kind: w.kind === 'folder' ? 'Folder · ' : w.external ? 'External worktree · ' : '',
      counted: [w.path],
    })),
  ]
  return [
    ...checkouts.map((row, index): ActionSheetItem => {
      const rowSessions = row.counted.flatMap((p) => sessionsByWorkspace.get(p) ?? [])
      const running = rowSessions.filter(sessionWorking).length
      return {
        id: `checkout:${row.path ?? 'all'}`,
        label: row.name,
        hint: `${row.kind}${rowSessions.length} ${rowSessions.length === 1 ? 'session' : 'sessions'}${running > 0 ? ` · ${running} running` : ''}`,
        role: 'radio',
        checked: repository.selected === row.path,
        section: index === 0 ? 'Show sessions from' : undefined,
        run: () => selectCheckout(repo, row.path),
      }
    }),
    { id: 'create', label: 'Create worktree…', separatorBefore: true, run: () => openWorktreeDialog(repo) },
    ...(worktree ? [{ id: 'rename', label: `Rename ${worktree.name}…`, run: () => handleWorktreeEdit(worktree) }] : []),
    ...(worktree?.managed
      ? [{ id: 'delete', label: `Delete worktree ${worktree.name}…`, danger: true, disabled: removing, run: () => setRemoveWorktreeTarget(worktree) }]
      : []),
    ...(worktree && !worktree.managed
      ? [{
          id: 'hide',
          label: `Hide ${worktree.name} from sidebar`,
          run: () => {
            selectCheckout(repo, null)
            hideCheckout(worktree.directory)
          },
        }]
      : []),
  ]
}

export function CheckoutMenu({
  checkoutMenu,
  setCheckoutMenu,
  checkoutMenuRepository,
  mobileLongPressActions,
  sessionsByWorkspace,
  selectCheckout,
  worktreeActions,
  refreshWorkspaceTree,
}: {
  /** The repository whose chip opened the menu, and where. */
  checkoutMenu: { repo: string; x: number; y: number } | null
  setCheckoutMenu: (menu: null) => void
  checkoutMenuRepository: ReturnType<typeof repositoryCheckouts> | null
  /** Touch: a sheet with each checkout's session counts instead of the menu. */
  mobileLongPressActions: boolean
  sessionsByWorkspace: Map<string, SessionResponse[]>
  selectCheckout: (repository: string, checkout: string | null) => void
  worktreeActions: WorktreeActions
  refreshWorkspaceTree: () => Promise<void>
}) {
  // Compiles cleanly (checked with the oxc React transform), but the memoized
  // code takes the eager bundle over its gzip budget; keep it uncompiled
  // until the budget has room.
  'use no memo'
  const { openWorktreeDialog, handleWorktreeEdit, setRemoveWorktreeTarget, worktreeRemovals } = worktreeActions
  const queryClient = useQueryClient()
  const pushToast = useToastStore((s) => s.push)
  const checkoutMenuSelection = checkoutMenuRepository?.selectedWorktree
  const checkoutMenuWorktree: WorktreeInfo | null = checkoutMenuSelection
    ? { name: checkoutMenuSelection.name, directory: checkoutMenuSelection.path, managed: checkoutMenuSelection.managed }
    : null

  // A checkout that is not OpenAgentd's to delete (a subfolder, an outside
  // worktree, or one whose folder is gone) leaves the sidebar only.
  const hideCheckout = (path: string) => {
    void setCodingWorkspaceVisibility(path, true)
      .then(async () => {
        await queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
        await refreshWorkspaceTree()
      })
      .catch((err: unknown) => {
        pushToast(failureToast("Couldn't remove it from the sidebar", err))
      })
  }

  return (
    <>
      {checkoutMenu && checkoutMenuRepository && mobileLongPressActions && (
        // Touch: an action sheet, names in sans, each checkout with its
        // session count and what runs there.
        <ActionSheet
          open
          onClose={() => setCheckoutMenu(null)}
          title={`Worktrees for ${workspaceLabel(checkoutMenu.repo)}`}
          items={checkoutSheetItems({
            repo: checkoutMenu.repo,
            repository: checkoutMenuRepository,
            worktree: checkoutMenuWorktree,
            sessionsByWorkspace,
            removing: checkoutMenuWorktree ? isRemoving(worktreeRemovals, checkoutMenuWorktree.directory) : false,
            selectCheckout,
            openWorktreeDialog,
            handleWorktreeEdit,
            setRemoveWorktreeTarget,
            hideCheckout,
          })}
        />
      )}
      {checkoutMenu && checkoutMenuRepository && !mobileLongPressActions && (
        <ContextMenu
          at={checkoutMenu}
          label={`Worktrees for ${workspaceLabel(checkoutMenu.repo)}`}
          onDismiss={() => setCheckoutMenu(null)}
          className="min-w-48 max-w-64"
        >
          <CheckoutMenuItem
            checked={checkoutMenuRepository.selected === null}
            onSelect={() => { selectCheckout(checkoutMenu.repo, null); setCheckoutMenu(null) }}
          >
            Workspace and worktrees
          </CheckoutMenuItem>
          <CheckoutMenuItem
            checked={checkoutMenuRepository.selected === checkoutMenu.repo}
            onSelect={() => { selectCheckout(checkoutMenu.repo, checkoutMenu.repo); setCheckoutMenu(null) }}
          >
            Main workspace
          </CheckoutMenuItem>
          {checkoutMenuRepository.worktrees.map((item, index, items) => (
            <Fragment key={item.path}>
              {/* Subfolders follow the worktrees, under their own heading. */}
              {item.kind === 'folder' && items[index - 1]?.kind !== 'folder' && (
                <>
                  <ContextMenuSeparator />
                  <div className={MENU_LABEL_CLASS} data-checkout-folders-heading="">Folders</div>
                </>
              )}
              <CheckoutMenuItem
                checked={checkoutMenuRepository.selected === item.path}
                title={item.missing ? `Folder not found at ${item.path}` : undefined}
                onSelect={() => { selectCheckout(checkoutMenu.repo, item.path); setCheckoutMenu(null) }}
              >
                <span className="min-w-0 flex-1 truncate font-mono">{item.name}</span>
                {item.missing
                  ? <MissingBadge />
                  : item.kind !== 'folder' && (item.external ?? !item.managed) && <Chip>external</Chip>}
              </CheckoutMenuItem>
            </Fragment>
          ))}
          <ContextMenuSeparator />
          <button
            type="button"
            role="menuitem"
            className={CONTEXT_MENU_ITEM_CLASS}
            onClick={() => {
              const repo = checkoutMenu.repo
              setCheckoutMenu(null)
              openWorktreeDialog(repo)
            }}
          >
            Create worktree…
          </button>
          {/* Worktree actions act on the selected worktree, which the chip
              names, so the menu never needs a second level. */}
          {checkoutMenuWorktree && (
            <button
              type="button"
              role="menuitem"
              className={CONTEXT_MENU_ITEM_CLASS}
              onClick={() => {
                setCheckoutMenu(null)
                handleWorktreeEdit(checkoutMenuWorktree)
              }}
            >
                {`Rename ${checkoutMenuWorktree.name}…`}
            </button>
          )}
          {checkoutMenuWorktree?.managed && (
            <button
              type="button"
              role="menuitem"
              className={CONTEXT_MENU_ITEM_DANGER_CLASS}
              disabled={isRemoving(worktreeRemovals, checkoutMenuWorktree.directory)}
              onClick={() => {
                setCheckoutMenu(null)
                setRemoveWorktreeTarget(checkoutMenuWorktree)
              }}
            >
                {`Delete worktree ${checkoutMenuWorktree.name}…`}
            </button>
          )}
          {checkoutMenuWorktree && !checkoutMenuWorktree.managed && (
            <button
              type="button"
              role="menuitem"
              className={CONTEXT_MENU_ITEM_CLASS}
              onClick={() => {
                const target = checkoutMenuWorktree.directory
                selectCheckout(checkoutMenu.repo, null)
                setCheckoutMenu(null)
                hideCheckout(target)
              }}
            >
                {`Hide ${checkoutMenuWorktree.name} from sidebar`}
            </button>
          )}
        </ContextMenu>
      )}
    </>
  )
}
