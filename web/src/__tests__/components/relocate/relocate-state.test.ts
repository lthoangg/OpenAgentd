import { describe, expect, it } from 'bun:test'
import type { WorkspaceRelocateResponse } from '@/api/types'
import { IllegalTransition } from '@/utils/machine'
import {
  isBrowsing,
  RELOCATE_START,
  relocateError,
  relocateMachine,
  shownFolder,
  type Relocate,
  type RelocateEvent,
} from '@/components/relocate/relocate-state'

const PREVIEW: WorkspaceRelocateResponse = {
  from: '/code/old', workspace: '/code/new', dry_run: true, sessions: 1, scheduled_tasks: 0, worktrees: [], groups: [], merge: false, target_sessions: 0, moved_worktrees: [], warnings: [],
}
const FOLDER = { path: '/code', parent: '/', directories: [] }
const FAILURE = { message: 'no' } as never
const STATES: Relocate[] = [
  RELOCATE_START,
  { kind: 'checking', seq: 1, to: '/code/new', listing: { kind: 'none' } },
  { kind: 'confirm', preview: PREVIEW, listing: { kind: 'none' }, error: null },
  { kind: 'moving', preview: PREVIEW, listing: { kind: 'none' } },
]
const EVENTS: RelocateEvent[] = [
  { type: 'reset' },
  { type: 'browse', seq: 1 },
  { type: 'listed', seq: 1, folder: FOLDER },
  { type: 'listFailed', seq: 1, error: null },
  { type: 'pick' },
  { type: 'pickFailed', error: FAILURE },
  { type: 'check', seq: 1, to: '/code/new' },
  { type: 'checked', seq: 1, preview: PREVIEW },
  { type: 'checkFailed', seq: 1, error: FAILURE },
  { type: 'back' },
  { type: 'move' },
  { type: 'moveFailed', error: FAILURE },
]
const run = (events: RelocateEvent[], from: Relocate = RELOCATE_START) => events.reduce(relocateMachine.transition, from)

describe('relocate', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(relocateMachine.moves().map(([s, e]) => `${s}/${e}`))
    const rejected: string[] = []
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => relocateMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected.push(`${state.kind}/${event.type}`)
      }
    }
    expect(rejected).toEqual([
      'picking/back', 'picking/move', 'picking/moveFailed',
      'checking/pick', 'checking/pickFailed', 'checking/check', 'checking/back', 'checking/move', 'checking/moveFailed',
      'confirm/browse', 'confirm/pick', 'confirm/pickFailed', 'confirm/check', 'confirm/moveFailed',
      'moving/browse', 'moving/pick', 'moving/pickFailed', 'moving/check', 'moving/back', 'moving/move',
    ])
  })

  it('walks pick, check, confirm and move', () => {
    const state = run([{ type: 'check', seq: 1, to: '/code/new' }, { type: 'checked', seq: 1, preview: PREVIEW }, { type: 'move' }])
    expect(state).toEqual({ kind: 'moving', preview: PREVIEW, listing: { kind: 'none' } })
  })

  it('drops a check answer that is not the one the step waits for', () => {
    const checking = run([{ type: 'check', seq: 2, to: '/code/new' }])
    expect(relocateMachine.transition(checking, { type: 'checked', seq: 1, preview: PREVIEW })).toBe(checking)
    // After a reset the dialog is picking again, and a late answer changes nothing.
    const reopened = relocateMachine.transition(checking, { type: 'reset' })
    expect(relocateMachine.transition(reopened, { type: 'checked', seq: 2, preview: PREVIEW })).toBe(reopened)
  })

  it('keeps the folder on screen while the next listing loads, and drops a listing clicked past', () => {
    const a = { ...FOLDER, path: '/code/a' }
    const b = { ...FOLDER, path: '/code/b' }
    let state = run([{ type: 'browse', seq: 1 }, { type: 'listed', seq: 1, folder: FOLDER }, { type: 'browse', seq: 2 }])
    expect(shownFolder(state)).toBe(FOLDER)
    expect(isBrowsing(state)).toBe(true)
    state = run([{ type: 'browse', seq: 3 }, { type: 'listed', seq: 3, folder: b }, { type: 'listed', seq: 2, folder: a }], state)
    expect(shownFolder(state)).toBe(b)
    expect(isBrowsing(state)).toBe(false)
  })

  it('a failed check returns to the picker with the reason; a failed move to the confirm', () => {
    expect(relocateError(run([{ type: 'check', seq: 1, to: '/x' }, { type: 'checkFailed', seq: 1, error: FAILURE }]))).toBe(FAILURE)
    const moving = STATES[3]
    expect(relocateMachine.transition(moving, { type: 'moveFailed', error: FAILURE })).toEqual({ kind: 'confirm', preview: PREVIEW, listing: { kind: 'none' }, error: FAILURE })
  })

  it('keeps the listing through the confirm, so Back returns to the same folder', () => {
    const state = run([
      { type: 'browse', seq: 1 }, { type: 'listed', seq: 1, folder: FOLDER },
      { type: 'check', seq: 2, to: '/code' }, { type: 'checked', seq: 2, preview: PREVIEW }, { type: 'back' },
    ])
    expect(state).toEqual({ kind: 'picking', listing: { kind: 'shown', folder: FOLDER }, error: null })
  })
})
