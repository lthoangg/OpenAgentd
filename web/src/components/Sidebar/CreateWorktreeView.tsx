// Compiles cleanly (checked with the oxc React transform), but the memoized
// code takes the eager bundle over its gzip budget; keep it uncompiled until
// the budget has room.
'use no memo'
/** Create worktree, loaded on first use (``CreateWorktreeDialog``). */
import { workspaceLabel } from '@/utils/workspace'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { WorktreeFields } from './WorktreeFields'
import type { WorktreeActions } from './useWorktreeActions'

export function CreateWorktreeView({ worktrees, error }: { worktrees: WorktreeActions; error: string | null }) {
  const { worktreeTarget, closeWorktreeDialog, worktreeName, setWorktreeName, worktreeBranch, setWorktreeBranch, worktreeLoading, submitWorktree } = worktrees
  return (
    <Dialog
      open={worktreeTarget !== null}
      onOpenChange={(open) => { if (!open) closeWorktreeDialog() }}
    >
      <DialogContent size="lg" sheet>
        <form onSubmit={submitWorktree}>
          <DialogHeader>
            <DialogTitle>Create worktree</DialogTitle>
            <DialogDescription>
              Isolated copy of {worktreeTarget ? workspaceLabel(worktreeTarget) : 'this workspace'}.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 space-y-3">
            <WorktreeFields
              source={worktreeTarget}
              name={worktreeName}
              branch={worktreeBranch}
              onNameChange={setWorktreeName}
              onBranchChange={setWorktreeBranch}
            />
            {error && <p role="alert" className="text-xs text-(--color-error)">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={closeWorktreeDialog}>Cancel</Button>
            <Button variant="primary" type="submit" pending={worktreeLoading}>
              {worktreeLoading ? 'Creating…' : 'Create and open'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
