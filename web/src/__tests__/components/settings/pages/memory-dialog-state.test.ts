import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  conflictShown,
  deleteAsked,
  discardTarget,
  memoryDialogMachine,
  newPageForm,
  NO_MEMORY_DIALOG,
  type MemoryDialog,
  type MemoryDialogEvent,
} from '@/components/settings/pages/memory-dialog-state'

const step = memoryDialogMachine.transition
const run = (events: MemoryDialogEvent[], from: MemoryDialog = NO_MEMORY_DIALOG) => events.reduce(step, from)

const STATES: MemoryDialog[] = [
  NO_MEMORY_DIALOG,
  { kind: 'naming', error: null },
  { kind: 'creating' },
  { kind: 'discarding', path: 'b.md' },
  { kind: 'confirming_delete' },
  { kind: 'deleting' },
  { kind: 'conflict' },
]
const EVENTS: MemoryDialogEvent[] = [
  { type: 'new_page' },
  { type: 'edit' },
  { type: 'refuse', error: 'exists' },
  { type: 'create' },
  { type: 'created' },
  { type: 'create_failed' },
  { type: 'ask_discard', path: 'b.md' },
  { type: 'ask_delete' },
  { type: 'delete' },
  { type: 'deleted' },
  { type: 'delete_failed' },
  { type: 'conflict' },
  { type: 'close' },
]

describe('memory dialog', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(memoryDialogMachine.moves().map(([s, e]) => `${s}/${e}`))
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => step(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('creates a page: refused, edited, written, closed', () => {
    const refused = run([{ type: 'new_page' }, { type: 'refuse', error: 'a.md already exists.' }])
    expect(newPageForm(refused)).toEqual({ open: true, error: 'a.md already exists.', creating: false })
    const edited = step(refused, { type: 'edit' })
    expect(newPageForm(edited).error).toBeNull()
    const creating = step(edited, { type: 'create' })
    expect(newPageForm(creating)).toEqual({ open: true, error: null, creating: true })
    // Pressed again while it writes: the table has no second create.
    expect(memoryDialogMachine.can(creating, { type: 'create' })).toBe(false)
    expect(step(creating, { type: 'created' })).toEqual(NO_MEMORY_DIALOG)
    expect(step(creating, { type: 'create_failed' })).toEqual({ kind: 'naming', error: null })
  })

  it('drops the reply of a create whose dialog was cancelled', () => {
    const cancelled = run([{ type: 'new_page' }, { type: 'create' }, { type: 'close' }])
    expect(step(cancelled, { type: 'created' })).toEqual(NO_MEMORY_DIALOG)
    const reopened = step(cancelled, { type: 'new_page' })
    expect(step(reopened, { type: 'create_failed' })).toBe(reopened)
  })

  it('deletes once, and gives way to the conflict on a 412', () => {
    const deleting = run([{ type: 'ask_delete' }, { type: 'delete' }])
    expect(deleteAsked(deleting)).toBe(true)
    expect(memoryDialogMachine.can(deleting, { type: 'delete' })).toBe(false)
    expect(step(deleting, { type: 'deleted' })).toEqual(NO_MEMORY_DIALOG)
    const conflict = step(deleting, { type: 'conflict' })
    expect(conflictShown(conflict)).toBe(true)
    expect(deleteAsked(conflict)).toBe(false)
  })

  it('holds the page waiting behind Discard changes', () => {
    const asked = step(NO_MEMORY_DIALOG, { type: 'ask_discard', path: 'b.md' })
    expect(discardTarget(asked)).toBe('b.md')
    expect(discardTarget(step(asked, { type: 'close' }))).toBeNull()
  })
})
