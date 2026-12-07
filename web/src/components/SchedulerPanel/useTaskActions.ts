/**
 * An automation's menu, delete confirmation and edit form, for its list row
 * and its detail: one state (``task-actions-state``), and the moves each
 * surface makes.
 */
import { useReducer } from 'react'

import { TASK_IDLE, taskActionsStep, taskMenuAt } from './task-actions-state'

export function useTaskActions() {
  const [taskActions, send] = useReducer(taskActionsStep, TASK_IDLE)
  return {
    taskActions,
    menuAt: taskMenuAt(taskActions),
    openMenu: (at: { x: number; y: number }) => send({ type: 'openMenu', at }),
    closeMenu: () => send({ type: 'closeMenu' }),
    askDelete: () => send({ type: 'askDelete' }),
    confirmingDelete: taskActions.kind === 'confirmDelete',
    /** The confirmation's ``onOpenChange``: it only ever closes itself. */
    setConfirmingDelete: (open: boolean) => {
      if (!open) send({ type: 'closeDelete' })
    },
    editing: taskActions.kind === 'editing',
    edit: () => send({ type: 'edit' }),
    doneEditing: () => send({ type: 'doneEditing' }),
  }
}
