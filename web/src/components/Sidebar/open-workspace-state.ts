import { defineMachine } from '@/utils/machine'
import type { WorkspaceBrowserState } from './browser'

/** Where a new workspace folder comes from: the OS folder picker, or the server's folders. */
export type FolderSurface = 'native' | 'browser'

/**
 * Open workspace… (``useOpenWorkspaceDialog``): the dialog is closed, or
 * a folder is being chosen, or the chosen folder waits to be trusted ("Let
 * agents work in …?"). A folder opens only from ``trusting``.
 *
 * - ``choosing``: ``loading`` while the OS picker is up and its folder is
 *   checked, or while a server folder is read. ``selected`` is what the OS
 *   picker chose.
 * - ``listing``: the server folder shown; it outlives the dialog, so the
 *   next open starts where the last one was. ``n`` is the newest read: the
 *   answer to an earlier click is dropped.
 *
 * Failures go to the sidebar's one error line (the caller's), not here.
 */
export type OpenWorkspace =
  | { kind: 'closed'; surface: FolderSurface; listing: WorkspaceBrowserState | null; n: number }
  | { kind: 'choosing'; surface: FolderSurface; listing: WorkspaceBrowserState | null; n: number; selected: string | null; loading: boolean }
  | { kind: 'trusting'; surface: FolderSurface; listing: WorkspaceBrowserState | null; n: number; selected: string | null; workspace: string }

export type OpenWorkspaceEvent =
  /** The OS picker opens, in the dialog. */
  | { type: 'open_native' }
  /** The server's folders, read again only when none were read yet. */
  | { type: 'open_browser' }
  | { type: 'picked'; path: string }
  /** The OS picker was closed with nothing, or its folder failed the check. */
  | { type: 'pick_ended' }
  | { type: 'browse' }
  | { type: 'listed'; n: number; listing: WorkspaceBrowserState }
  | { type: 'list_failed'; n: number }
  | { type: 'trust'; workspace: string }
  /** Back from the trust question to the folder it asked about. */
  | { type: 'back' }
  | { type: 'close' }
  /** Allow and open. */
  | { type: 'opened' }

export const workspaceDialogClosed = (surface: FolderSurface): OpenWorkspace => ({ kind: 'closed', surface, listing: null, n: 0 })

const openNative = (s: OpenWorkspace): OpenWorkspace =>
  ({ kind: 'choosing', surface: 'native', listing: s.listing, n: s.n, selected: null, loading: true })
const openBrowser = (s: OpenWorkspace): OpenWorkspace => {
  const read = s.listing === null
  return { kind: 'choosing', surface: 'browser', listing: s.listing, n: read ? s.n + 1 : s.n, selected: null, loading: read }
}
const close = (s: OpenWorkspace): OpenWorkspace => ({ kind: 'closed', surface: s.surface, listing: s.listing, n: s.n })
/** A read's answer: the newest one is the folder shown, the dialog open or not. */
function listed(s: OpenWorkspace, e: Extract<OpenWorkspaceEvent, { type: 'listed' }>): OpenWorkspace {
  if (e.n !== s.n) return s
  return s.kind === 'choosing' ? { ...s, listing: e.listing, loading: false } : { ...s, listing: e.listing }
}
function listFailed(s: OpenWorkspace, e: Extract<OpenWorkspaceEvent, { type: 'list_failed' }>): OpenWorkspace {
  return e.n === s.n && s.kind === 'choosing' ? { ...s, loading: false } : s
}

const OPENS = { open_native: openNative, open_browser: openBrowser }
const ANSWERS = { listed, list_failed: listFailed }

export const openWorkspaceMachine = defineMachine<OpenWorkspace, OpenWorkspaceEvent>('open workspace', {
  closed: { ...OPENS, ...ANSWERS, close: (s) => s },
  choosing: {
    ...OPENS,
    ...ANSWERS,
    // Still checking the folder: the spinner stays until the check answers.
    picked: (s, e) => ({ ...s, selected: e.path }),
    pick_ended: (s) => ({ ...s, loading: false }),
    browse: (s) => ({ ...s, n: s.n + 1, loading: true }),
    trust: (s, e) => ({ kind: 'trusting', surface: s.surface, listing: s.listing, n: s.n, selected: s.selected, workspace: e.workspace }),
    close,
  },
  trusting: {
    ...OPENS,
    ...ANSWERS,
    back: (s) => ({ kind: 'choosing', surface: s.surface, listing: s.listing, n: s.n, selected: s.selected, loading: false }),
    // The check of the OS picker's folder ends after it asked.
    pick_ended: (s) => s,
    close,
    opened: close,
  },
})

/** A read the dialog just started, by its number, or ``null``. */
export const pendingRead = (s: OpenWorkspace): number | null => (s.kind === 'choosing' && s.surface === 'browser' && s.loading ? s.n : null)
