/**
 * SidebarConfirmDialogs — the sidebar's destructive-action confirmations
 * (delete a session that works or has automations · delete a worktree), on the
 * shared ConfirmDialog so each one is busy after the first press and closes
 * when the work is done.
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

/** A session waiting for its delete to be confirmed, and what the dialog says of it. */
export interface SessionDeleteTarget {
  session: SessionResponse
  /** Its agent is still working. */
  working: boolean
  /** The names of the automations deleted with it. */
  automations: string[]
}

interface SidebarConfirmDialogsProps {
  deleteTarget: SessionDeleteTarget | null
  setDeleteTarget: (value: SessionDeleteTarget | null) => void
  onConfirmSessionDelete: () => void | Promise<unknown>
  removeWorktreeTarget: WorktreeInfo | null
  /** What deleting it does to its branch, once the server has said. */
  removeWorktreePreview: WorktreeRemoveResponse | null
  setRemoveWorktreeTarget: (value: WorktreeInfo | null) => void
  onConfirmRemoveWorktree: () => void | Promise<unknown>
}

/** Names shown before the rest are counted. */
const NAMED_AUTOMATIONS = 3

/** What deleting the session does, beyond what its Undo toast says. */
function sessionDeleteNote({ session, working, automations }: SessionDeleteTarget): string {
  const title = `"${session.title || 'Untitled'}"`
  const parts: string[] = []
  if (working) parts.push(`The agent in ${title} is still working. Deleting stops it and deletes the session's messages.`)
  if (automations.length > 0) {
    const named = automations.slice(0, NAMED_AUTOMATIONS).map((name) => `"${name}"`)
    const more = automations.length - named.length
    if (more > 0) named.push(`${more} more`)
    const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0]
    const where = working ? 'here' : `in ${title}`
    parts.push(automations.length === 1
      ? `The automation ${list} runs ${where} and is deleted too.`
      : `The automations ${list} run ${where} and are deleted too.`)
  }
  return parts.join(' ')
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
        description={deleteTarget && sessionDeleteNote(deleteTarget)}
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
