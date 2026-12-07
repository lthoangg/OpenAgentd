import { defineMachine } from '@/utils/machine'

/**
 * An automation's own surfaces (``useTaskActions``, for its list row and its
 * detail): its ⋯ menu, the delete confirmation, and the edit form in the
 * detail's place. One at a time.
 *
 * - ``idle``: the row or the detail.
 * - ``menu``: Run now, Pause, Delete…, at ``at`` (a phone shows the same
 *   choices as an action sheet).
 * - ``confirmDelete``: "Delete automation?".
 * - ``editing``: the edit form (the detail only).
 *
 * A menu row closes the menu before it runs, so Delete… asks from ``idle``
 * as well.
 */
export type TaskActions =
  | { kind: 'idle' }
  | { kind: 'menu'; at: { x: number; y: number } }
  | { kind: 'confirmDelete' }
  | { kind: 'editing' }

export type TaskActionsEvent =
  | { type: 'openMenu'; at: { x: number; y: number } }
  /** The menu was dismissed (or a row closed it). */
  | { type: 'closeMenu' }
  | { type: 'askDelete' }
  /** The confirmation closed: cancelled, or the task was deleted. */
  | { type: 'closeDelete' }
  | { type: 'edit' }
  /** The edit form saved or was cancelled. */
  | { type: 'doneEditing' }

export const TASK_IDLE: TaskActions = { kind: 'idle' }

const openMenu = (_: TaskActions, e: { at: { x: number; y: number } }): TaskActions => ({ kind: 'menu', at: e.at })
const askDelete = (): TaskActions => ({ kind: 'confirmDelete' })
const unchanged = (s: TaskActions): TaskActions => s

export const taskActionsMachine = defineMachine<TaskActions, TaskActionsEvent>('task actions', {
  idle: {
    openMenu,
    askDelete,
    edit: () => ({ kind: 'editing' }),
    // A menu's dismiss, or a dialog's close, can land after the surface already closed.
    closeMenu: unchanged,
    closeDelete: unchanged,
  },
  menu: {
    // A right click elsewhere on the row moves the menu there.
    openMenu,
    closeMenu: () => TASK_IDLE,
    askDelete,
  },
  confirmDelete: {
    closeDelete: () => TASK_IDLE,
  },
  editing: {
    doneEditing: () => TASK_IDLE,
  },
})

export const taskActionsStep = (s: TaskActions, e: TaskActionsEvent): TaskActions => taskActionsMachine.transition(s, e)

/** Where the ⋯ menu is open, or ``null``. */
export const taskMenuAt = (s: TaskActions): { x: number; y: number } | null => (s.kind === 'menu' ? s.at : null)
