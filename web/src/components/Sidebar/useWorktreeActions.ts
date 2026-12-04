/**
 * A repository's worktrees from the sidebar: create one (and open a session
 * in it), rename one, and delete a managed one after a confirmation that says
 * what happens to its branch. Each removal is its own state
 * (``worktree-removal-state``), by directory, so removals at once do not
 * overwrite each other; ``removedWorktreePaths`` (derived from them) keeps a
 * deleted worktree off the rows while a stale tree still lists it, and lets
 * go of it when the tree shows it gone and then back, or a worktree is made
 * at its path again.
 *
 * The dialogs (Create, Rename, the removal's confirmation) are one state
 * (``worktree-dialog-state``): one is open at a time, saving belongs to the
 * open one, and a reply that comes after its dialog closed is dropped.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { listWorktrees, removeWorktree } from '@/api/client'
import type { WorktreeInfo } from '@/api/types'
import {
  loadWorktreesForSource,
  recoverCreatedWorktreeAfterTransientError,
  removeManagedWorktree,
  submitWorktreeSession,
} from './worktrees'
import { submitWorktreeRename } from './worktree-dialog'
import {
  CLOSED_DIALOG,
  createForm,
  editForm,
  isCreateSaving,
  isEditSaving,
  previewRequest,
  removeConfirmation,
  worktreeDialogMachine,
} from './worktree-dialog-state'
import { NO_REMOVALS, observeTree, removalsStep, removedPaths } from './worktree-removal-state'

export type WorktreeActions = ReturnType<typeof useWorktreeActions>

export function useWorktreeActions({
  worktreeSourceByDirectory,
  refreshWorkspaceTree,
  onMobileClose,
  setError,
  onRemoved,
}: {
  /** Worktree directory → the repository it belongs to. */
  worktreeSourceByDirectory: Map<string, string>
  refreshWorkspaceTree: () => Promise<void>
  onMobileClose?: () => void
  /** The sidebar's one error line, which the worktree dialogs show. */
  setError: (error: string | null) => void
  /** A managed worktree was deleted from disk. */
  onRemoved: (directory: string) => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const worktreeEditInputRef = useRef<HTMLInputElement>(null)
  // Which dialog is open and what it is doing.
  const [worktreeDialog, moveDialog] = useReducer(worktreeDialogMachine.transition, CLOSED_DIALOG)
  const { target: worktreeTarget, name: worktreeName, branch: worktreeBranch } = createForm(worktreeDialog)
  const worktreeLoading = isCreateSaving(worktreeDialog)
  const { target: worktreeEditTarget, title: worktreeEditTitle } = editForm(worktreeDialog)
  const worktreeEditLoading = isEditSaving(worktreeDialog)
  // Removing a managed worktree deletes it from disk (git worktree remove),
  // which can drop uncommitted work, so it must be confirmed (error
  // prevention) like session-delete and workspace-removal already are.
  const { target: removeWorktreeTarget, preview: removeWorktreePreview } = removeConfirmation(worktreeDialog)
  // Every removal by directory: spinning, or deleted and kept off the rows.
  const [worktreeRemovals, moveRemoval] = useReducer(removalsStep, NO_REMOVALS)
  // What the tree shows about the deleted ones follows the tree: moved in render.
  for (const event of observeTree(worktreeRemovals, (directory) => worktreeSourceByDirectory.has(directory))) moveRemoval(event)
  const removedWorktreePaths = useMemo(() => removedPaths(worktreeRemovals), [worktreeRemovals])
  // Open the removal's confirmation for ``item``, or close it with ``null``.
  const setRemoveWorktreeTarget = (item: WorktreeInfo | null) => {
    if (!item) moveDialog({ type: 'close' })
    else moveDialog({ type: 'open_remove', target: item, source: worktreeSourceByDirectory.get(item.directory) ?? null })
  }

  // What the removal does to the worktree's branch (a dry run), for the
  // dialog, which stands without the answer; it only loses the branch line.
  // The reply names its dialog, so one that comes late is dropped.
  const checking = previewRequest(worktreeDialog)
  useEffect(() => {
    if (!checking) return
    const { n, source, target } = checking
    removeWorktree(source, target.directory, { dryRun: true })
      .then((preview) => moveDialog({ type: 'previewed', n, preview }))
      .catch(() => moveDialog({ type: 'preview_failed', n }))
  }, [checking])

  useEffect(() => {
    if (worktreeEditTarget) worktreeEditInputRef.current?.focus()
  }, [worktreeEditTarget])

  const loadWorktreesForTarget = useCallback((path: string) => loadWorktreesForSource(path, listWorktrees), [])

  const openWorktreeDialog = (path: string) => {
    moveDialog({ type: 'open_create', target: path })
    setError(null)
  }

  const handleRemoveWorktree = async (item: WorktreeInfo) => {
    if (!item.managed) return
    const directory = item.directory
    moveRemoval({ directory, type: 'start' })
    setError(null)
    try {
      const result = await removeManagedWorktree(item, {
        // No other dialog is open once a removal is confirmed.
        worktreeTarget: null,
        worktreeSourceByDirectory,
        loadWorktreesForSource: loadWorktreesForTarget,
        refreshWorkspaceTree,
      })
      if (!result) {
        moveRemoval({ directory, type: 'fail' })
        return
      }
      moveRemoval({ directory: result.removedDirectory, type: 'done' })
      onRemoved(result.removedDirectory)
    } catch (err) {
      moveRemoval({ directory, type: 'fail' })
      setError(err instanceof Error ? err.message : "Couldn't remove worktree")
    }
  }

  // Commit the removal from the confirmation dialog.
  const confirmRemoveWorktree = () => {
    const target = removeWorktreeTarget
    moveDialog({ type: 'close' })
    if (target) void handleRemoveWorktree(target)
  }

  const submitWorktree = async (event: React.FormEvent) => {
    event.preventDefault()
    if (worktreeDialog.kind !== 'creating') return
    const { n, target, name, branch } = worktreeDialog
    moveDialog({ type: 'submit' })
    setError(null)
    try {
      const created = await submitWorktreeSession({
        worktreeTarget: target,
        worktreeName: name,
        worktreeBranch: branch,
        queryClient,
        refreshWorkspaceTree,
        navigate,
        onMobileClose,
        loadWorktreesForSource: loadWorktreesForTarget,
      })
      moveRemoval({ directory: created.workspace, type: 'reappear' })
      moveDialog({ type: 'created', n })
    } catch (err) {
      const recovered = await recoverCreatedWorktreeAfterTransientError({
        error: err,
        worktreeTarget: target,
        worktreeName: name,
        loadWorktreesForSource: loadWorktreesForTarget,
        refreshWorkspaceTree,
        navigate: ({ to }) => navigate({ to }),
        onMobileClose,
      })
      if (recovered) {
        moveRemoval({ directory: recovered.workspace, type: 'reappear' })
        moveDialog({ type: 'created', n })
        setError(null)
        return
      }
      moveDialog({ type: 'create_failed', n })
      setError(err instanceof Error ? err.message : "Couldn't create worktree")
    }
  }

  const handleWorktreeEdit = (item: WorktreeInfo) => {
    moveDialog({ type: 'open_edit', target: item })
  }

  const submitWorktreeTitle = async (e: React.FormEvent) => {
    e.preventDefault()
    if (worktreeDialog.kind !== 'editing') return
    const { n, target, title } = worktreeDialog
    moveDialog({ type: 'submit' })
    setError(null)
    try {
      const renamed = await submitWorktreeRename({
        target,
        title,
        refreshWorkspaceTree,
      })
      // Nothing to save (an empty title): the form stays as it was.
      moveDialog({ type: renamed ? 'renamed' : 'rename_failed', n })
    } catch (err) {
      moveDialog({ type: 'rename_failed', n })
      setError(err instanceof Error ? err.message : "Couldn't rename worktree")
    }
  }

  return {
    worktreeTarget,
    worktreeName,
    setWorktreeName: (name: string) => moveDialog({ type: 'set_name', name }),
    worktreeBranch,
    setWorktreeBranch: (branch: string) => moveDialog({ type: 'set_branch', branch }),
    worktreeLoading,
    worktreeRemovals,
    removedWorktreePaths,
    removeWorktreeTarget,
    removeWorktreePreview,
    setRemoveWorktreeTarget,
    confirmRemoveWorktree,
    worktreeEditTarget,
    worktreeEditTitle,
    setWorktreeEditTitle: (title: string) => moveDialog({ type: 'set_title', title }),
    worktreeEditLoading,
    worktreeEditInputRef,
    /** Cancel whichever dialog is open. */
    closeWorktreeDialog: () => moveDialog({ type: 'close' }),
    openWorktreeDialog,
    submitWorktree,
    handleWorktreeEdit,
    submitWorktreeTitle,
  }
}
