import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import type { WorktreeInfo, WorktreeRemoveResponse } from '@/api/types'
import {
  worktreeDialogMachine,
  type WorktreeDialog,
  type WorktreeDialogEvent,
} from '@/components/Sidebar/worktree-dialog-state'

const wt = { name: 'a', directory: '/wt/a', branch: 'b', managed: true } as WorktreeInfo
const preview = { branch_note: 'kept' } as unknown as WorktreeRemoveResponse
const step = worktreeDialogMachine.transition

const creating: WorktreeDialog = { kind: 'creating', n: 1, target: '/repo', name: 'x', branch: 'y' }
const createSaving: WorktreeDialog = { kind: 'create_saving', n: 1, target: '/repo', name: 'x', branch: 'y' }
const editing: WorktreeDialog = { kind: 'editing', n: 1, target: wt, title: 'T' }
const editSaving: WorktreeDialog = { kind: 'edit_saving', n: 1, target: wt, title: 'T' }
const checking: WorktreeDialog = { kind: 'remove_checking', n: 1, target: wt, source: '/repo' }
const confirming: WorktreeDialog = { kind: 'confirming_remove', n: 1, target: wt, preview: null }
const closed: WorktreeDialog = { kind: 'closed', n: 1 }

const STATES = [closed, creating, createSaving, editing, editSaving, checking, confirming]
const EVENTS: WorktreeDialogEvent[] = [
  { type: 'open_create', target: '/repo' },
  { type: 'open_edit', target: wt },
  { type: 'open_remove', target: wt, source: '/repo' },
  { type: 'close' },
  { type: 'set_name', name: 'n' },
  { type: 'set_branch', branch: 'b' },
  { type: 'set_title', title: 't' },
  { type: 'submit' },
  { type: 'created', n: 1 },
  { type: 'create_failed', n: 1 },
  { type: 'renamed', n: 1 },
  { type: 'rename_failed', n: 1 },
  { type: 'previewed', n: 1, preview },
  { type: 'preview_failed', n: 1 },
]

describe('worktree dialog', () => {
  it('lists a move for every state and event, or rejects it', () => {
    const listed = new Set(worktreeDialogMachine.moves().map(([s, e]) => `${s}/${e}`))
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => step(state, event)).toThrow(IllegalTransition)
      }
    }
    // The replies are the only events every state takes: a late one is dropped.
    for (const state of STATES) {
      for (const type of ['created', 'create_failed', 'renamed', 'rename_failed', 'previewed', 'preview_failed']) {
        expect(listed.has(`${state.kind}/${type}`)).toBe(true)
      }
    }
  })

  it('opens one dialog at a time, a new generation each time', () => {
    const create = step(closed, { type: 'open_create', target: '/repo' })
    expect(create).toEqual({ kind: 'creating', n: 2, target: '/repo', name: '', branch: '' })
    // Opening another replaces it: two dialogs are never open.
    const edit = step(create, { type: 'open_edit', target: wt })
    expect(edit).toEqual({ kind: 'editing', n: 3, target: wt, title: 'a' })
    expect(step(edit, { type: 'open_remove', target: wt, source: null })).toEqual({
      kind: 'confirming_remove', n: 4, target: wt, preview: null,
    })
    expect(step(edit, { type: 'open_remove', target: wt, source: '/repo' })).toEqual({
      kind: 'remove_checking', n: 4, target: wt, source: '/repo',
    })
    // An unmanaged worktree has no dry run to ask for.
    expect(step(closed, { type: 'open_remove', target: { ...wt, managed: false }, source: '/repo' }).kind).toBe('confirming_remove')
  })

  it('does not open another dialog while one is saving', () => {
    expect(step(createSaving, { type: 'open_edit', target: wt })).toBe(createSaving)
    expect(step(editSaving, { type: 'open_create', target: '/other' })).toBe(editSaving)
  })

  it('closing keeps the generation, so the next open is a new one', () => {
    for (const state of STATES) expect(step(state, { type: 'close' })).toEqual({ kind: 'closed', n: 1 })
  })

  it('takes typing in a dialog, also while it saves', () => {
    expect(step(creating, { type: 'set_name', name: 'q' })).toMatchObject({ kind: 'creating', name: 'q', branch: 'y' })
    expect(step(creating, { type: 'set_branch', branch: 'q' })).toMatchObject({ kind: 'creating', name: 'x', branch: 'q' })
    expect(step(createSaving, { type: 'set_name', name: 'q' })).toMatchObject({ kind: 'create_saving', name: 'q' })
    expect(step(editing, { type: 'set_title', title: 'q' })).toMatchObject({ kind: 'editing', title: 'q' })
    expect(step(editSaving, { type: 'set_title', title: 'q' })).toMatchObject({ kind: 'edit_saving', title: 'q' })
  })

  it('creates: submit saves, the reply closes it or gives the form back with what was typed', () => {
    const saving = step(creating, { type: 'submit' })
    expect(saving).toEqual(createSaving)
    expect(step(saving, { type: 'created', n: 1 })).toEqual(closed)
    expect(step(saving, { type: 'create_failed', n: 1 })).toEqual(creating)
    // Submit again while saving: one request.
    expect(step(saving, { type: 'submit' })).toBe(saving)
  })

  it('renames: submit saves, the reply closes it or gives the form back', () => {
    const saving = step(editing, { type: 'submit' })
    expect(saving).toEqual(editSaving)
    expect(step(saving, { type: 'renamed', n: 1 })).toEqual(closed)
    expect(step(saving, { type: 'rename_failed', n: 1 })).toEqual(editing)
  })

  it('removes: the dry run reply fills the preview; without it the dialog stands', () => {
    expect(step(checking, { type: 'previewed', n: 1, preview })).toEqual({ ...confirming, preview })
    expect(step(checking, { type: 'preview_failed', n: 1 })).toEqual(confirming)
  })

  it('drops a late reply: after close, after another dialog opened, from an earlier attempt', () => {
    // Closed while saving: the reply finds a closed dialog.
    const afterClose = step(createSaving, { type: 'close' })
    expect(step(afterClose, { type: 'created', n: 1 })).toBe(afterClose)
    expect(step(afterClose, { type: 'create_failed', n: 1 })).toBe(afterClose)

    // Closed and opened again for the same target, saving: the first reply is not this one's.
    const second = step(step(afterClose, { type: 'open_create', target: '/repo' }), { type: 'submit' })
    expect(second).toMatchObject({ kind: 'create_saving', n: 2 })
    expect(step(second, { type: 'created', n: 1 })).toBe(second)
    expect(step(second, { type: 'create_failed', n: 1 })).toBe(second)

    // Another dialog is open now.
    const edit = step(afterClose, { type: 'open_edit', target: wt })
    expect(step(edit, { type: 'renamed', n: 1 })).toBe(edit)
    expect(step(edit, { type: 'created', n: 1 })).toBe(edit)

    // A dry run answered for a worktree whose confirmation was replaced.
    const other = step(checking, { type: 'open_remove', target: { ...wt, directory: '/wt/b' }, source: '/repo' })
    expect(step(other, { type: 'previewed', n: 1, preview })).toBe(other)
    expect(step(other, { type: 'preview_failed', n: 1 })).toBe(other)
    // And a second answer after the first.
    expect(step(confirming, { type: 'previewed', n: 1, preview })).toBe(confirming)
  })
})
