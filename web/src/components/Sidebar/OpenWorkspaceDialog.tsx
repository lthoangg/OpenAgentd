// Not compiled, as when this code was part of Sidebar, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
/**
 * Open workspace…: where a new workspace folder comes from. The desktop app
 * on its own server asks the OS folder picker; everywhere else the user
 * browses the server's folders. Either way a folder opens only after the
 * user has trusted it ("Let agents work in …?").
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { CornerLeftUp, Folder } from 'lucide-react'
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
import {
  loadWorkspaceBrowser,
  pickWorkspaceDirectory,
  shouldUseServerWorkspaceBrowser,
  validateTrustedWorkspace,
} from './browser'
import { consumeTrustedWorkspace, selectTrustedWorkspace } from './trust'
import { openWorkspaceMachine, pendingRead, workspaceDialogClosed, type OpenWorkspaceEvent } from './open-workspace-state'

export type OpenWorkspaceDialogState = ReturnType<typeof useOpenWorkspaceDialog>

const NO_DIRS: Array<{ name: string; path: string }> = []

/**
 * The dialog's state and the ``open`` that starts it. ``error`` is the
 * sidebar's one error line, shared with the worktree dialogs; ``onOpen``
 * opens the folder the user trusted.
 */
export function useOpenWorkspaceDialog({
  isTauri,
  isTauriMobile,
  openKey,
  setError,
  onOpen,
}: {
  isTauri: boolean
  isTauriMobile: boolean
  /** Bump to open the dialog (e.g. from a "no workspace attached" CTA). */
  openKey: number
  setError: (error: string | null) => void
  onOpen: (path: string) => void
}) {
  // The dialog's one state (open-workspace-state). A ref, so a read takes
  // the number its answer carries and the async steps see it as it is now;
  // ``view`` mirrors it for drawing.
  const openWorkspace = useRef(workspaceDialogClosed(isTauri ? 'native' : 'browser'))
  const [view, setView] = useState(openWorkspace.current)
  const move = useCallback((event: OpenWorkspaceEvent) => {
    openWorkspace.current = openWorkspaceMachine.transition(openWorkspace.current, event)
    setView(openWorkspace.current)
  }, [])

  /** Reads the server folder the dialog just asked for (``pendingRead``). */
  const read = useCallback(async (path: string | null) => {
    const n = pendingRead(openWorkspace.current)
    if (n === null) return
    try {
      move({ type: 'listed', n, listing: await loadWorkspaceBrowser(path) })
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read directory")
      move({ type: 'list_failed', n })
    }
  }, [move, setError])
  const browse = (path: string | null) => {
    setError(null)
    move({ type: 'browse' })
    void read(path)
  }

  const open = useCallback(async () => {
    setError(null)
    if (await shouldUseServerWorkspaceBrowser(isTauri, isTauriMobile)) {
      // The folder shown last, or the server's starting folder.
      move({ type: 'open_browser' })
      void read(null)
      return
    }
    move({ type: 'open_native' })
    try {
      const selected = await pickWorkspaceDirectory()
      if (!selected) {
        move({ type: 'pick_ended' })
        return
      }
      move({ type: 'picked', path: selected })
      move({ type: 'trust', workspace: await validateTrustedWorkspace(selected) })
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't open workspace")
      move({ type: 'pick_ended' })
    }
  }, [isTauri, isTauriMobile, move, read, setError])

  useEffect(() => {
    if (openKey > 0) void open()
  }, [openKey, open])

  const browserPath = view.listing?.path ?? null
  const openSelectedFolder = async () => {
    try {
      const trustedWorkspace = await selectTrustedWorkspace(browserPath, validateTrustedWorkspace)
      if (!trustedWorkspace) return
      move({ type: 'trust', workspace: trustedWorkspace })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Workspace is invalid')
    }
  }

  const trustWorkspace = view.kind === 'trusting' ? view.workspace : null
  const confirmTrustedWorkspace = () => {
    const nextState = consumeTrustedWorkspace(trustWorkspace)
    if (!nextState.workspaceToOpen) return
    move({ type: 'opened' })
    onOpen(nextState.workspaceToOpen)
  }

  return {
    open,
    nativeFolderPickerEnabled: view.surface === 'native',
    dialogOpen: view.kind !== 'closed',
    close: () => move({ type: 'close' }),
    selectedWorkspace: view.kind === 'closed' ? null : view.selected,
    browserPath,
    parentPath: view.listing?.parent ?? null,
    dirs: view.listing?.directories ?? NO_DIRS,
    loading: view.kind === 'choosing' && view.loading,
    trustWorkspace,
    back: () => move({ type: 'back' }),
    browse,
    openSelectedFolder,
    confirmTrustedWorkspace,
  }
}

export function OpenWorkspaceDialog({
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
                    <CornerLeftUp size={12} className="shrink-0" aria-hidden="true" />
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
