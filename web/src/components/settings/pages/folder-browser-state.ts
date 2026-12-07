import type { WorkspaceBrowserState } from '@/components/Sidebar/browser'
import { defineMachine } from '@/utils/machine'

/**
 * Block a folder's list of the server's folders (``BlockFolderDialog``):
 * the folder shown, and the one being read. While a folder is read the last
 * one stays on screen; a failure keeps it and says why. Each open starts
 * again at the server's starting folder (``open``).
 *
 * ``n`` is the newest read; the answer to an earlier click is dropped.
 */
export type FolderBrowser =
  | { kind: 'loading'; n: number; listing: WorkspaceBrowserState | null }
  | { kind: 'ready'; n: number; listing: WorkspaceBrowserState | null; error: string | null }

export type FolderBrowserEvent =
  | { type: 'open' }
  | { type: 'browse' }
  | { type: 'listed'; n: number; listing: WorkspaceBrowserState }
  | { type: 'failed'; n: number; error: string }

export const FOLDERS_UNREAD: FolderBrowser = { kind: 'ready', n: 0, listing: null, error: null }

const open = (s: FolderBrowser): FolderBrowser => ({ kind: 'loading', n: s.n + 1, listing: null })
const browse = (s: FolderBrowser): FolderBrowser => ({ kind: 'loading', n: s.n + 1, listing: s.listing })
/** The answer to a read a newer one replaced. */
const stale = (s: FolderBrowser): FolderBrowser => s

export const folderBrowserMachine = defineMachine<FolderBrowser, FolderBrowserEvent>('folder browser', {
  ready: { open, browse, listed: stale, failed: stale },
  loading: {
    open,
    browse,
    listed: (s, e) => (e.n === s.n ? { kind: 'ready', n: s.n, listing: e.listing, error: null } : s),
    failed: (s, e) => (e.n === s.n ? { kind: 'ready', n: s.n, listing: s.listing, error: e.error } : s),
  },
})
