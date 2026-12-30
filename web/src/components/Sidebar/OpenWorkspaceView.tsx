// Compiles cleanly (checked with the oxc React transform), but the memoized
// code takes the eager bundle over its gzip budget; keep it uncompiled until
// the budget has room.
'use no memo'
/** What Open workspace… draws: the server's folders, the OS picker's folder, and the trust question. */
import { Folder } from 'lucide-react'
import { workspaceLabel } from '@/utils/workspace'
import { Button } from '@/components/ui/button'
import { LIST_ROW_GEOMETRY, listRowSurface, listRowText } from '@/components/ui/list-row'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { EmptyState } from '@/components/ui/empty-state'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { OpenWorkspaceDialogState } from './OpenWorkspaceDialog'

export function OpenWorkspaceView({
  state,
  error,
  isTauriMobile,
}: {
  state: OpenWorkspaceDialogState
  error: string | null
  isTauriMobile: boolean
}) {
  const {
    open,
    nativeFolderPickerEnabled,
    dialogOpen,
    close,
    selectedWorkspace,
    browserPath,
    parentPath,
    dirs,
    loading,
    trustWorkspace,
    back,
    browse,
    openSelectedFolder,
    confirmTrustedWorkspace,
  } = state
  return (
    <Dialog
      open={dialogOpen}
      onOpenChange={(open) => { if (!open) close() }}
    >
      <DialogContent showCloseButton={false} className="min-w-0">
        {trustWorkspace ? (
          <>
            <DialogHeader>
              <DialogTitle>Let agents work in {workspaceLabel(trustWorkspace)}?</DialogTitle>
              {/* The Undo limit is the snapshot's: edited files up to 2 MB, not what a command moved or deleted. */}
              <DialogDescription>
                They can read, change and delete files in this folder, and run commands there. Undo in the chat
                brings back files they edited, up to 2 MB each.
              </DialogDescription>
            </DialogHeader>
            <p className="break-all font-mono text-xs text-(--color-text-muted)">{trustWorkspace}</p>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={back}>Back</Button>
              <Button variant="primary" type="button" onClick={confirmTrustedWorkspace}>Allow and open</Button>
            </DialogFooter>
          </>
        ) : nativeFolderPickerEnabled && !isTauriMobile ? (
          <>
            <DialogHeader>
              <DialogTitle>Open workspace</DialogTitle>
              <DialogDescription>
                Use the desktop folder picker to choose a workspace.
              </DialogDescription>
            </DialogHeader>
            <div className="min-w-0 space-y-2">
              {selectedWorkspace && (
                <p className="min-w-0 font-mono text-xs text-(--color-text-muted) [overflow-wrap:anywhere]" title={selectedWorkspace}>
                  {selectedWorkspace}
                </p>
              )}
              {error && <p role="alert" className="text-xs text-(--color-error)">{error}</p>}
            </div>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={close}>Cancel</Button>
              <Button variant="primary" type="button" pending={loading} onClick={() => { void open() }}>
                {loading ? 'Opening…' : 'Choose folder…'}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Open workspace</DialogTitle>
              <DialogDescription>Choose a workspace folder on the server.</DialogDescription>
            </DialogHeader>
            <div className="min-w-0 space-y-2">
              {/* The folder on screen, then its folders as list rows between
                  two hairlines: a list in the dialog, not a card inside it. */}
              <p className="min-w-0 font-mono text-xs text-(--color-text-muted) [overflow-wrap:anywhere]" title={browserPath ?? undefined}>
                {browserPath ?? 'Loading folders…'}
              </p>
              <div data-folder-list="" className="max-h-64 space-y-px scroll-y border-y border-(--color-border-subtle) py-1">
                {parentPath && (
                  <button
                    type="button"
                    className={cn(LIST_ROW_GEOMETRY, listRowSurface(), listRowText())}
                    onClick={() => browse(parentPath)}
                  >
                    <span className="min-w-0 truncate">Up one folder</span>
                  </button>
                )}
                {loading && dirs.length === 0 && (
                  <div role="status" aria-label="Loading folders" className="space-y-2 px-2 py-3">
                    <Skeleton className="h-3 w-2/3" />
                    <Skeleton className="h-3 w-1/2" />
                    <Skeleton className="h-3 w-3/5" />
                  </div>
                )}
                {!loading && dirs.length === 0 && (
                  <EmptyState compact icon={Folder} title="No folders here" className="px-2 py-3" />
                )}
                {dirs.map((dir) => (
                  <button
                    type="button"
                    key={dir.path}
                    className={cn(LIST_ROW_GEOMETRY, listRowSurface(), listRowText())}
                    onClick={() => browse(dir.path)}
                  >
                    <Folder size={12} className="shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate">{dir.name}</span>
                  </button>
                ))}
              </div>
              {error && <p role="alert" className="text-xs text-(--color-error)">{error}</p>}
            </div>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={close}>Cancel</Button>
              <Button variant="primary" type="button" disabled={!browserPath || loading} onClick={openSelectedFolder}>Open this folder</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
