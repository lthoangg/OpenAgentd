import { describe, expect, it } from 'bun:test'
import {
  READING,
  editorDraft,
  editorError,
  hasUnsavedEdits,
  isEditing,
  planEditorMachine,
  type PlanEditor,
  type PlanEditorEvent,
} from '@/components/WorkspacePanel/plan-editor-state'
import { IllegalTransition } from '@/utils/machine'

const EDITING: PlanEditor = { kind: 'editing', draft: 'abc', baseRevision: 2, saveError: null }
const SAVING: PlanEditor = { kind: 'saving', draft: 'abc', baseRevision: 2 }
const STATES: PlanEditor[] = [READING, EDITING, SAVING]
const EVENTS: PlanEditorEvent[] = [
  { type: 'edit', content: 'x', revision: 1 },
  { type: 'type', draft: 'y' },
  { type: 'cancel' },
  { type: 'save' },
  { type: 'saved' },
  { type: 'failed', message: 'no' },
  { type: 'conflict' },
]

describe('plan editor', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(planEditorMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => planEditorMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(21 - 8)
  })

  it('opens on the plan it was asked for, with no old error', () => {
    expect(planEditorMachine.transition(READING, { type: 'edit', content: '# Plan', revision: 4 })).toEqual({
      kind: 'editing', draft: '# Plan', baseRevision: 4, saveError: null,
    })
  })

  it('a failed save returns to editing on the same draft and revision, with its message', () => {
    let state = planEditorMachine.transition(EDITING, { type: 'save' })
    expect(state).toEqual(SAVING)
    state = planEditorMachine.transition(state, { type: 'type', draft: 'abcd' })
    state = planEditorMachine.transition(state, { type: 'failed', message: "Couldn't save the plan." })
    expect(state).toEqual({ kind: 'editing', draft: 'abcd', baseRevision: 2, saveError: "Couldn't save the plan." })
    expect(editorError(state)).toBe("Couldn't save the plan.")
  })

  it('a conflict keeps the draft and the revision it opened on, so the next save conflicts again until it is reopened', () => {
    const state = planEditorMachine.transition(SAVING, { type: 'conflict' })
    expect(state).toEqual({ kind: 'editing', draft: 'abc', baseRevision: 2, saveError: null })
  })

  it('a save that went through closes the editor; Save again starts clean', () => {
    expect(planEditorMachine.transition(SAVING, { type: 'saved' })).toBe(READING)
    const again = planEditorMachine.transition(EDITING, { type: 'save' })
    expect(again.kind).toBe('saving')
  })

  it('selectors read the one state', () => {
    expect(isEditing(READING)).toBe(false)
    expect(isEditing(SAVING)).toBe(true)
    expect(editorDraft(READING)).toBe('')
    expect(hasUnsavedEdits(EDITING, 'abc')).toBe(false)
    expect(hasUnsavedEdits(EDITING, 'other')).toBe(true)
    expect(hasUnsavedEdits(READING, 'other')).toBe(false)
  })
})
