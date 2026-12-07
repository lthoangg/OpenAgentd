import { defineMachine } from '@/utils/machine'

/**
 * Settings → Workspace groups' one form (``WorkspaceGroupsSettings``):
 * none, a group being edited in its row, or a new group being made.
 * Opening one closes the other.
 *
 * A save closes the form it was made from only: ``saved`` names it, so a
 * save that answers after the person opened another form leaves that one.
 */
export type GroupForm = { kind: 'none' } | { kind: 'editing'; id: string } | { kind: 'creating' }

export type GroupFormEvent =
  | { type: 'edit'; id: string }
  | { type: 'create' }
  | { type: 'cancel' }
  /** ``id``: the group saved, or ``null`` for a new one. */
  | { type: 'saved'; id: string | null }

export const NO_GROUP_FORM: GroupForm = { kind: 'none' }

const edit = (_s: GroupForm, e: Extract<GroupFormEvent, { type: 'edit' }>): GroupForm => ({ kind: 'editing', id: e.id })
const create = (): GroupForm => ({ kind: 'creating' })

export const groupFormMachine = defineMachine<GroupForm, GroupFormEvent>('group form', {
  none: { edit, create, saved: (s) => s },
  editing: {
    edit,
    create,
    cancel: () => NO_GROUP_FORM,
    saved: (s, e) => (e.id === s.id ? NO_GROUP_FORM : s),
  },
  creating: {
    edit,
    create,
    cancel: () => NO_GROUP_FORM,
    saved: (s, e) => (e.id === null ? NO_GROUP_FORM : s),
  },
})

export const groupFormStep = (s: GroupForm, e: GroupFormEvent): GroupForm => groupFormMachine.transition(s, e)
