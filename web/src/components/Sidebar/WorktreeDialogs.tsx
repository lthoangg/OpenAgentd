// Compiles cleanly (checked with the oxc React transform), but the memoized
// code takes the eager bundle over its gzip budget; keep it uncompiled until
// the budget has room.
'use no memo'
/** The worktree dialogs: Create worktree and Rename worktree. */
import type { ComponentProps } from 'react'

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
import { lazySurface, useSurfaceMounted } from '@/lib/lazy-surface'
import type { WorktreeActions } from './useWorktreeActions'

const CreateView = lazySurface(() => import('./CreateWorktreeView'), 'CreateWorktreeView')

/** Mounted once first opened, then kept so closing still fades out. */
export function CreateWorktreeDialog(props: ComponentProps<typeof CreateView>) {
  return useSurfaceMounted(props.worktrees.worktreeTarget !== null) ? <CreateView {...props} /> : null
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
