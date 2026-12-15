import { defineMachine } from '@/utils/machine'

/**
 * The dialogs of a page that edits files (``settings.memory``, and
 * ``settings.agents`` for agent files): one at a time, so two stacked, or
 * "creating" with no New page dialog, cannot be stated.
 *
 * - ``naming``: the New page dialog; ``error`` says why the path was refused.
 *   The path typed is form input, kept by the page (it outlives a Cancel).
 * - ``creating``: its starter page is being written; a second Create waits.
 * - ``discarding``: the page ``path`` was asked for while this one has
 *   unsaved edits; Discard changes opens it.
 * - ``confirming_delete`` / ``deleting``: the delete question, then its request.
 * - ``conflict``: a save or delete found the page changed elsewhere (412).
 *
 * The page holds it in a ref, so a second press in the same frame (before
 * the disabled button re-renders) finds ``creating`` or ``deleting`` and does
 * nothing.
 */
export type MemoryDialog =
  | { kind: 'closed' }
  | { kind: 'naming'; error: string | null }
  | { kind: 'creating' }
  | { kind: 'discarding'; path: string }
  | { kind: 'confirming_delete' }
  | { kind: 'deleting' }
  | { kind: 'conflict' }

export type MemoryDialogEvent =
  | { type: 'new_page' }
  /** The path was edited: a refusal no longer applies. */
  | { type: 'edit' }
  /** The path names a page that exists: the dialog says so and stays. */
  | { type: 'refuse'; error: string }
  | { type: 'create' }
  | { type: 'created' }
  | { type: 'create_failed' }
  | { type: 'ask_discard'; path: string }
  | { type: 'ask_delete' }
  | { type: 'delete' }
  | { type: 'deleted' }
  | { type: 'delete_failed' }
  /** A save (from the save bar, or the phone editor) or a delete answered 412. */
  | { type: 'conflict' }
  | { type: 'close' }

export const NO_MEMORY_DIALOG: MemoryDialog = { kind: 'closed' }

const close = (): MemoryDialog => NO_MEMORY_DIALOG
/** A reply for a request whose dialog was closed: nothing left to change. */
const late = (s: MemoryDialog): MemoryDialog => s

export const memoryDialogMachine = defineMachine<MemoryDialog, MemoryDialogEvent>('memory dialog', {
  closed: {
    new_page: () => ({ kind: 'naming', error: null }),
    ask_discard: (_s, e) => ({ kind: 'discarding', path: e.path }),
    ask_delete: () => ({ kind: 'confirming_delete' }),
    // Save runs from the save bar with no dialog open.
    conflict: () => ({ kind: 'conflict' }),
    close: late,
    // Cancel does not stop a create; its reply finds the dialog gone.
    created: late,
    create_failed: late,
  },
  naming: {
    edit: () => ({ kind: 'naming', error: null }),
    refuse: (_s, e) => ({ kind: 'naming', error: e.error }),
    create: () => ({ kind: 'creating' }),
    close,
    // A create cancelled, then New page again: the first one's reply is dropped.
    created: late,
    create_failed: late,
  },
  creating: {
    // The field stays editable while it writes, as it was.
    edit: late,
    created: close,
    // The dialog stays, as typed; a toast says why.
    create_failed: () => ({ kind: 'naming', error: null }),
    close,
  },
  discarding: {
    close,
  },
  confirming_delete: {
    delete: () => ({ kind: 'deleting' }),
    close,
  },
  deleting: {
    deleted: close,
    // The question closes; a toast says why.
    delete_failed: close,
    // The delete question gives way to the conflict: one dialog at a time.
    conflict: () => ({ kind: 'conflict' }),
    // The confirmation closes itself once its request settles.
    close: late,
  },
  conflict: {
    close,
    // A second save from the save bar's ⌘S while it shows: still the one dialog.
    conflict: late,
  },
})

/** Whether the New page dialog is up, its refusal, and whether it is writing. */
export function newPageForm(s: MemoryDialog): { open: boolean; error: string | null; creating: boolean } {
  if (s.kind === 'naming') return { open: true, error: s.error, creating: false }
  if (s.kind === 'creating') return { open: true, error: null, creating: true }
  return { open: false, error: null, creating: false }
}

/** The page waiting behind Discard changes, or ``null``. */
export const discardTarget = (s: MemoryDialog): string | null => (s.kind === 'discarding' ? s.path : null)

export const deleteAsked = (s: MemoryDialog): boolean => s.kind === 'confirming_delete' || s.kind === 'deleting'

export const conflictShown = (s: MemoryDialog): boolean => s.kind === 'conflict'
