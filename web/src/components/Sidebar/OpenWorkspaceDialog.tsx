// Not compiled: the React Compiler bails out of this file — "Cannot access
// refs during render" (a ref is passed to a function) — with or without the
// directive.
'use no memo'
/**
 * Open workspace…: where a new workspace folder comes from. The desktop app
 * on its own server asks the OS folder picker; everywhere else the user
 * browses the server's folders. Either way a folder opens only after the
 * user has trusted it ("Let agents work in …?").
 */
import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react'
import { lazySurface, useSurfaceMounted } from '@/lib/lazy-surface'
import {
  loadWorkspaceBrowser,
  pickWorkspaceDirectory,
  shouldUseServerWorkspaceBrowser,
  validateTrustedWorkspace,
} from './browser'
import { consumeTrustedWorkspace, selectTrustedWorkspace } from './trust'
import { openWorkspaceMachine, pendingRead, workspaceDialogClosed, type OpenWorkspaceEvent } from './open-workspace-state'

export type OpenWorkspaceDialogState = ReturnType<typeof useOpenWorkspaceDialog>

// Drawn only once opened, so it stays out of the startup bundle and is
// prefetched while the app is idle, like the other lazy surfaces.
const View = lazySurface(() => import('./OpenWorkspaceView'), 'OpenWorkspaceView')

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

/** Mounts once first opened and then stays, so closing still fades out. */
export function OpenWorkspaceDialog(props: ComponentProps<typeof View>) {
  return useSurfaceMounted(props.state.dialogOpen) ? <View {...props} /> : null
}
