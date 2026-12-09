/**
 * "Locate folder…" (``RelocateWorkspaceDialog``), from opening to the move
 * (``web/src/AGENTS.md`` → State machines).
 *
 * - ``picking``: choosing the new folder, in the OS picker or the server's
 *   folder browser.
 * - ``checking``: the dry run for ``to`` is out; it counts what moves.
 * - ``confirm``: the dry run's answer, waiting for Move workspace.
 * - ``moving``: the move is out. The dialog cannot close meanwhile.
 *
 * ``listing`` is the server browser's folder, kept across the steps so Back
 * returns to it. Each request carries the number the dialog gave it
 * (``seq``); only the answer to the request the state waits for lands, so a
 * listing clicked past or a check from before the dialog closed is dropped.
 */
import type { WorkspaceRelocateResponse } from '@/api/types'
import type { WorkspaceBrowserState } from '@/components/Sidebar/browser'
import type { InlineFailure } from '@/lib/inline-failure'
import { defineMachine } from '@/utils/machine'

export type FolderListing =
  | { kind: 'none' }
  /** Request ``seq`` is out; ``shown`` stays on screen until it answers. */
  | { kind: 'loading'; seq: number; shown: WorkspaceBrowserState | null }
  | { kind: 'shown'; folder: WorkspaceBrowserState }

export type Relocate =
  | { kind: 'picking'; listing: FolderListing; error: InlineFailure | null }
  | { kind: 'checking'; seq: number; to: string; listing: FolderListing }
  | { kind: 'confirm'; preview: WorkspaceRelocateResponse; listing: FolderListing; error: InlineFailure | null }
  | { kind: 'moving'; preview: WorkspaceRelocateResponse; listing: FolderListing }

export type RelocateEvent =
  /** The dialog opened (or closed): start over at the picker. */
  | { type: 'reset' }
  /** The server browser asked for a folder's listing as request ``seq``. */
  | { type: 'browse'; seq: number }
  | { type: 'listed'; seq: number; folder: WorkspaceBrowserState }
  /** No listing, home included; ``error`` says why, null when there is nothing to say. */
  | { type: 'listFailed'; seq: number; error: InlineFailure | null }
  /** The OS folder picker opens: the last failure goes. */
  | { type: 'pick' }
  /** The OS folder picker failed to open. */
  | { type: 'pickFailed'; error: InlineFailure }
  /** The dry run for ``to`` went out as request ``seq``. */
  | { type: 'check'; seq: number; to: string }
  | { type: 'checked'; seq: number; preview: WorkspaceRelocateResponse }
  | { type: 'checkFailed'; seq: number; error: InlineFailure }
  /** Back on the confirm step. */
  | { type: 'back' }
  | { type: 'move' }
  | { type: 'moveFailed'; error: InlineFailure }

export const RELOCATE_START: Relocate = { kind: 'picking', listing: { kind: 'none' }, error: null }

const shownOf = (listing: FolderListing): WorkspaceBrowserState | null =>
  listing.kind === 'shown' ? listing.folder : listing.kind === 'loading' ? listing.shown : null

/** The listing after an answer: only the request it waits for lands. */
const answered = (listing: FolderListing, seq: number, folder: WorkspaceBrowserState | null): FolderListing => {
  if (listing.kind !== 'loading' || listing.seq !== seq) return listing
  if (folder) return { kind: 'shown', folder }
  return listing.shown ? { kind: 'shown', folder: listing.shown } : { kind: 'none' }
}

const isCurrentListing = (listing: FolderListing, seq: number): boolean => listing.kind === 'loading' && listing.seq === seq
const loading = (listing: FolderListing, seq: number): FolderListing => ({ kind: 'loading', seq, shown: shownOf(listing) })

// Listing answers can arrive in any step: the browser stays mounted under
// the dry run, and its folder is kept for Back.
const listed = <S extends Relocate>(s: S, e: { seq: number; folder: WorkspaceBrowserState }): S => ({ ...s, listing: answered(s.listing, e.seq, e.folder) })
const listFailedQuietly = <S extends Relocate>(s: S, e: { seq: number }): S => ({ ...s, listing: answered(s.listing, e.seq, null) })
const reset = (): Relocate => RELOCATE_START

export const relocateMachine = defineMachine<Relocate, RelocateEvent>('relocate', {
  picking: {
    reset,
    browse: (s, e) => ({ ...s, listing: loading(s.listing, e.seq), error: null }),
    listed,
    listFailed: (s, e) => (isCurrentListing(s.listing, e.seq)
      ? { ...s, listing: answered(s.listing, e.seq, null), error: e.error ?? s.error }
      : s),
    pickFailed: (s, e) => ({ ...s, error: e.error }),
    pick: (s) => ({ ...s, error: null }),
    check: (s, e) => ({ kind: 'checking', seq: e.seq, to: e.to, listing: s.listing }),
    // A check from before a reset: dropped.
    checked: (s) => s,
    checkFailed: (s) => s,
  },
  checking: {
    reset,
    // The folder list stays clickable while the dry run is out.
    browse: (s, e) => ({ ...s, listing: loading(s.listing, e.seq) }),
    listed,
    listFailed: listFailedQuietly,
    checked: (s, e) => (e.seq === s.seq ? { kind: 'confirm', preview: e.preview, listing: s.listing, error: null } : s),
    checkFailed: (s, e) => (e.seq === s.seq ? { kind: 'picking', listing: s.listing, error: e.error } : s),
  },
  confirm: {
    reset,
    listed,
    listFailed: listFailedQuietly,
    // An older check that answers after a newer one landed: dropped.
    checked: (s) => s,
    checkFailed: (s) => s,
    back: (s) => ({ kind: 'picking', listing: s.listing, error: s.error }),
    move: (s) => ({ kind: 'moving', preview: s.preview, listing: s.listing }),
  },
  moving: {
    reset,
    listed,
    listFailed: listFailedQuietly,
    checked: (s) => s,
    checkFailed: (s) => s,
    moveFailed: (s, e) => ({ kind: 'confirm', preview: s.preview, listing: s.listing, error: e.error }),
  },
})

export const relocateStep = (s: Relocate, e: RelocateEvent): Relocate => relocateMachine.transition(s, e)

/** The server browser's folder on screen, if any. */
export const shownFolder = (s: Relocate): WorkspaceBrowserState | null => shownOf(s.listing)

/** A listing request is out. */
export const isBrowsing = (s: Relocate): boolean => s.listing.kind === 'loading'

/** The failure to show, in the steps that show one. */
export const relocateError = (s: Relocate): InlineFailure | null =>
  s.kind === 'picking' || s.kind === 'confirm' ? s.error : null

/** The dry run's answer, on the confirm and moving steps. */
export const relocatePreview = (s: Relocate): WorkspaceRelocateResponse | null =>
  s.kind === 'confirm' || s.kind === 'moving' ? s.preview : null
