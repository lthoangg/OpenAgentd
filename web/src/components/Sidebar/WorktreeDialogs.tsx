// Not compiled, as when this code was part of Sidebar, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
/** The worktree dialogs: Create worktree and Rename worktree. */
import { workspaceLabel } from '@/utils/workspace'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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

export function CreateWorktreeDialog({ worktrees, error }: { worktrees: WorktreeActions; error: string | null }) {
  const { worktreeTarget, closeWorktreeDialog, worktreeName, setWorktreeName, worktreeBranch, setWorktreeBranch, worktreeLoading, submitWorktree } = worktrees
  return (
    <Dialog
      open={worktreeTarget !== null}
      onOpenChange={(open) => { if (!open) closeWorktreeDialog() }}
    >
      <DialogContent size="lg">
        <form onSubmit={submitWorktree} className="space-y-3">
          <DialogHeader>
            <DialogTitle>Create worktree</DialogTitle>
            <DialogDescription>
              Isolated copy of {worktreeTarget ? workspaceLabel(worktreeTarget) : 'this workspace'}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {/* Where the copy comes from: one line under the title, the full
                path in its tooltip. */}
            {worktreeTarget && (
              <p className="flex min-w-0 items-baseline gap-2 text-xs text-(--color-text-muted)">
                <span className="shrink-0">From</span>
                <Tooltip className="min-w-0">
                  <TooltipTrigger
                    className="min-w-0"
                    render={<span data-worktree-source="" className="block truncate font-mono text-(--color-text-2)">{worktreeTarget}</span>}
                  />
                  <TooltipContent>{worktreeTarget}</TooltipContent>
                </Tooltip>
              </p>
            )}
            <WorktreeFields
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

export function RenameWorktreeDialog({ worktrees, error }: { worktrees: WorktreeActions; error: string | null }) {
  const { worktreeEditTarget, closeWorktreeDialog, worktreeEditTitle, setWorktreeEditTitle, worktreeEditLoading, worktreeEditInputRef, submitWorktreeTitle } = worktrees
  return (
    <Dialog
      open={worktreeEditTarget !== null}
      onOpenChange={(open) => { if (!open) closeWorktreeDialog() }}
    >
      <DialogContent size="xs" padding="compact">
        <form onSubmit={submitWorktreeTitle} className="space-y-3">
          <DialogHeader>
            <DialogTitle>Rename worktree</DialogTitle>
            {worktreeEditTarget?.directory ? (
              <Tooltip className="min-w-0">
                <TooltipTrigger
                  className="min-w-0"
                  render={<DialogDescription className="max-w-full truncate text-xs leading-4">{workspaceLabel(worktreeEditTarget.directory)}</DialogDescription>}
                />
                <TooltipContent>{worktreeEditTarget.directory}</TooltipContent>
              </Tooltip>
            ) : (
              <DialogDescription className="max-w-full truncate text-xs leading-4">Rename this sidebar item.</DialogDescription>
            )}
          </DialogHeader>
          <div>
            <Input
              ref={worktreeEditInputRef}
              value={worktreeEditTitle}
              onChange={(e) => setWorktreeEditTitle(e.target.value)}
              spellCheck={false}
              className="max-md:pointer-coarse:text-base"
              aria-label="Worktree title"
              maxLength={255}
            />
            {error && <p role="alert" className="mt-2 text-xs text-(--color-error)">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={closeWorktreeDialog}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={!worktreeEditTitle.trim()} pending={worktreeEditLoading}>
              {worktreeEditLoading ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
