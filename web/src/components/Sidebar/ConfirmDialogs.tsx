/**
 * SidebarConfirmDialogs — the sidebar's destructive-action confirmations
 * (delete a running chat · delete a worktree), on the shared ConfirmDialog
 * so each one is busy after the first press and closes when the work is done.
 * Extracted from Sidebar.tsx as a purely presentational component driven by
 * props, so the main component stays focused on state/orchestration (house
 * pattern — see Sidebar.*.ts).
 *
 * Each dialog is a portal, so rendering them together here (rather than
 * inline at each call site) has no visual/layout effect.
 */
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Callout } from '@/components/ui/callout'
import { workspaceLabel } from '@/utils/workspace'
import type { SessionResponse, WorktreeInfo, WorktreeRemoveResponse } from '@/api/types'

interface SidebarConfirmDialogsProps {
  deleteTarget: SessionResponse | null
  setDeleteTarget: (value: SessionResponse | null) => void
  onConfirmSessionDelete: () => void | Promise<unknown>
  removeWorktreeTarget: WorktreeInfo | null
  /** What deleting it does to its branch, once the server has said. */
  removeWorktreePreview: WorktreeRemoveResponse | null
  setRemoveWorktreeTarget: (value: WorktreeInfo | null) => void
  onConfirmRemoveWorktree: () => void | Promise<unknown>
}

/** The branch line of the Delete worktree dialog; null when the branch is left alone. */
function branchNote(preview: WorktreeRemoveResponse | null): string | null {
  if (!preview?.branch) return null
  if (preview.branch_deleted) return `Branch ${preview.branch} is merged and is deleted too.`
  const commits = preview.unmerged_commits ?? 0
  if (commits < 1) return null
  return `Branch ${preview.branch} has ${commits} ${commits === 1 ? 'commit that is' : 'commits that are'} on no other branch, so the branch is kept.`
}

export function SidebarConfirmDialogs({
  deleteTarget,
  setDeleteTarget,
  onConfirmSessionDelete,
  removeWorktreeTarget,
  removeWorktreePreview,
  setRemoveWorktreeTarget,
  onConfirmRemoveWorktree,
}: SidebarConfirmDialogsProps) {
  const note = branchNote(removeWorktreePreview)
  return (
    <>
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}
        title="Delete this session?"
        description={`The agent in "${deleteTarget?.title || 'Untitled'}" is still working. Deleting stops it and deletes the session's messages.`}
        confirmLabel="Delete session"
        onConfirm={onConfirmSessionDelete}
      />

      <ConfirmDialog
        open={removeWorktreeTarget !== null}
        onOpenChange={(open) => { if (!open) setRemoveWorktreeTarget(null) }}
        title="Delete this worktree?"
        description={`"${removeWorktreeTarget ? workspaceLabel(removeWorktreeTarget.directory) : ''}" is deleted from disk, with any uncommitted changes in it. This can't be undone.`}
        confirmLabel="Delete worktree"
        onConfirm={onConfirmRemoveWorktree}
      >
        {note && <Callout tone="info" role="status">{note}</Callout>}
      </ConfirmDialog>
    </>
  )
}
