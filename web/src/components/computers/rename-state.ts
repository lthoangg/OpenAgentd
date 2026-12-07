import { defineMachine } from '@/utils/machine'

/**
 * Rename, in a computer's Details (``ComputerDetailsDialog``): the name
 * shows, or a field edits it, or the new name is being saved. A failure
 * keeps the field with what was typed and says why.
 *
 * Closing the dialog ends the edit; a save that answers after that is
 * dropped, so its failure never greets the next open.
 */
export type Rename =
  | { kind: 'viewing' }
  | { kind: 'editing'; draft: string; error: string | null }
  | { kind: 'saving'; draft: string }

export type RenameEvent =
  | { type: 'edit'; name: string }
  | { type: 'type'; draft: string }
  | { type: 'save' }
  | { type: 'saved' }
  | { type: 'save_failed'; error: string }
  /** Cancel, Escape, or the dialog closing. */
  | { type: 'cancel' }

export const VIEWING: Rename = { kind: 'viewing' }

/** A save's answer after the edit was closed. */
const late = (s: Rename): Rename => s

export const renameMachine = defineMachine<Rename, RenameEvent>('computer rename', {
  viewing: {
    edit: (_s, e) => ({ kind: 'editing', draft: e.name, error: null }),
    cancel: late,
    saved: late,
    save_failed: late,
  },
  editing: {
    type: (s, e) => ({ ...s, draft: e.draft }),
    save: (s) => ({ kind: 'saving', draft: s.draft }),
    cancel: () => VIEWING,
    saved: late,
    save_failed: late,
  },
  saving: {
    saved: () => VIEWING,
    save_failed: (s, e) => ({ kind: 'editing', draft: s.draft, error: e.error }),
    // The dialog closed while it saves: the answer is dropped.
    cancel: () => VIEWING,
  },
})

/** The name being edited (or saved), or ``null`` while the name shows. */
export const draftOf = (s: Rename): string | null => (s.kind === 'viewing' ? null : s.draft)
