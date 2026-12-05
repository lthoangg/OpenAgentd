import { defineMachine } from '@/utils/machine'
import type { WorktreeInfo, WorktreeRemoveResponse } from '@/api/types'

/**
 * The worktree dialog of the sidebar (``useWorktreeActions``): one dialog at
 * a time (Create, Rename, or the confirmation before a removal), so two of
 * them open, or "saving" with no dialog, cannot be stated.
 *
 * Every state carries ``n``, the dialog's generation: each open makes the
 * next one, and a reply of a request carries the ``n`` it was made for. A
 * reply that finds another ``n`` (the dialog closed, or opened again, for
 * the same worktree even) or another state is dropped, so it cannot close,
 * reopen or fail a dialog it does not belong to.
 *
 * - ``creating``: the form of a new worktree off ``target`` (a workspace).
 * - ``create_saving``: the session is being made; the form stays as typed.
 * - ``editing`` / ``edit_saving``: the same for a worktree's title.
 * - ``remove_checking``: the removal's confirmation is open and the dry run
 *   (what happens to the branch) is on its way; the dialog stands without it.
 * - ``confirming_remove``: the confirmation, with the dry run's answer or
 *   ``null`` (not asked, failed, or not here yet).
 */
export type WorktreeDialog =
  | { kind: 'closed'; n: number }
  | { kind: 'creating'; n: number; target: string; name: string; branch: string }
  | { kind: 'create_saving'; n: number; target: string; name: string; branch: string }
  | { kind: 'editing'; n: number; target: WorktreeInfo; title: string }
  | { kind: 'edit_saving'; n: number; target: WorktreeInfo; title: string }
  | { kind: 'remove_checking'; n: number; target: WorktreeInfo; source: string }
  | { kind: 'confirming_remove'; n: number; target: WorktreeInfo; preview: WorktreeRemoveResponse | null }

export type WorktreeDialogEvent =
  | { type: 'open_create'; target: string }
  | { type: 'open_edit'; target: WorktreeInfo }
  /** ``source`` is the repository to ask, or ``null`` when there is nothing to ask. */
  | { type: 'open_remove'; target: WorktreeInfo; source: string | null }
  | { type: 'close' }
  | { type: 'set_name'; name: string }
  | { type: 'set_branch'; branch: string }
  | { type: 'set_title'; title: string }
  | { type: 'submit' }
  // The replies carry the generation of the dialog that made the request.
  | { type: 'created'; n: number }
  | { type: 'create_failed'; n: number }
  | { type: 'renamed'; n: number }
  | { type: 'rename_failed'; n: number }
  | { type: 'previewed'; n: number; preview: WorktreeRemoveResponse }
  | { type: 'preview_failed'; n: number }

export const CLOSED_DIALOG: WorktreeDialog = { kind: 'closed', n: 0 }

const closedAfter = (s: WorktreeDialog): WorktreeDialog => ({ kind: 'closed', n: s.n })

function opened(event: WorktreeDialogEvent, n: number): WorktreeDialog {
  if (event.type === 'open_create') return { kind: 'creating', n, target: event.target, name: '', branch: '' }
  if (event.type === 'open_edit') return { kind: 'editing', n, target: event.target, title: event.target.name }
  if (event.type === 'open_remove') {
    // An unmanaged worktree, or one with no repository known, has no dry run to ask for.
    return event.target.managed && event.source
      ? { kind: 'remove_checking', n, target: event.target, source: event.source }
      : { kind: 'confirming_remove', n, target: event.target, preview: null }
  }
  return { kind: 'closed', n }
}

const open = (s: WorktreeDialog, e: WorktreeDialogEvent): WorktreeDialog => opened(e, s.n + 1)

/** A reply for a request of a dialog that is not this one: nothing to do. */
const late = <S>(s: S): S => s

const LATE = { created: late, create_failed: late, renamed: late, rename_failed: late, previewed: late, preview_failed: late }
const OPENS = { open_create: open, open_edit: open, open_remove: open }

export const worktreeDialogMachine = defineMachine<WorktreeDialog, WorktreeDialogEvent>('worktree dialog', {
  closed: {
    ...LATE,
    ...OPENS,
    close: late,
  },
  creating: {
    ...LATE,
    ...OPENS,
    close: closedAfter,
    set_name: (s, e) => ({ ...s, name: e.name }),
    set_branch: (s, e) => ({ ...s, branch: e.branch }),
    submit: (s) => ({ ...s, kind: 'create_saving' }),
  },
  create_saving: {
    ...LATE,
    // A dialog that saves is the one thing on screen: nothing replaces it.
    open_create: late,
    open_edit: late,
    open_remove: late,
    // Cancel does not stop the request; its reply is dropped.
    close: closedAfter,
    set_name: (s, e) => ({ ...s, name: e.name }),
    set_branch: (s, e) => ({ ...s, branch: e.branch }),
    // Submitted again while it saves: one request.
    submit: late,
    created: (s, e) => (e.n === s.n ? closedAfter(s) : s),
    create_failed: (s, e) => (e.n === s.n ? { ...s, kind: 'creating' } : s),
  },
  editing: {
    ...LATE,
    ...OPENS,
    close: closedAfter,
    set_title: (s, e) => ({ ...s, title: e.title }),
    submit: (s) => ({ ...s, kind: 'edit_saving' }),
  },
  edit_saving: {
    ...LATE,
    open_create: late,
    open_edit: late,
    open_remove: late,
    close: closedAfter,
    set_title: (s, e) => ({ ...s, title: e.title }),
    submit: late,
    renamed: (s, e) => (e.n === s.n ? closedAfter(s) : s),
    rename_failed: (s, e) => (e.n === s.n ? { ...s, kind: 'editing' } : s),
  },
  remove_checking: {
    ...LATE,
    ...OPENS,
    close: closedAfter,
    previewed: (s, e) => (e.n === s.n ? { kind: 'confirming_remove', n: s.n, target: s.target, preview: e.preview } : s),
    // The dialog stands without the answer; it only loses the branch line.
    preview_failed: (s, e) => (e.n === s.n ? { kind: 'confirming_remove', n: s.n, target: s.target, preview: null } : s),
  },
  confirming_remove: {
    ...LATE,
    ...OPENS,
    close: closedAfter,
  },
})

/** The fields of the Create form, or empty when it is not the dialog. */
export function createForm(s: WorktreeDialog): { target: string | null; name: string; branch: string } {
  return s.kind === 'creating' || s.kind === 'create_saving'
    ? { target: s.target, name: s.name, branch: s.branch }
    : { target: null, name: '', branch: '' }
}

export const isCreateSaving = (s: WorktreeDialog): boolean => s.kind === 'create_saving'

/** The Rename form, or empty when it is not the dialog. */
export function editForm(s: WorktreeDialog): { target: WorktreeInfo | null; title: string } {
  return s.kind === 'editing' || s.kind === 'edit_saving' ? { target: s.target, title: s.title } : { target: null, title: '' }
}

export const isEditSaving = (s: WorktreeDialog): boolean => s.kind === 'edit_saving'

/** The confirmation that waits for its dry run, or ``null``. */
export function previewRequest(s: WorktreeDialog): Extract<WorktreeDialog, { kind: 'remove_checking' }> | null {
  return s.kind === 'remove_checking' ? s : null
}

/** The worktree whose removal is being confirmed, and what the dry run said. */
export function removeConfirmation(s: WorktreeDialog): { target: WorktreeInfo | null; preview: WorktreeRemoveResponse | null } {
  if (s.kind === 'remove_checking') return { target: s.target, preview: null }
  if (s.kind === 'confirming_remove') return { target: s.target, preview: s.preview }
  return { target: null, preview: null }
}
