import { describe, expect, it } from 'bun:test'
import { TASK_IDLE, taskActionsMachine, taskMenuAt, type TaskActions, type TaskActionsEvent } from '@/components/SchedulerPanel/task-actions-state'
import { IllegalTransition } from '@/utils/machine'

const AT = { x: 1, y: 2 }
const STATES: TaskActions[] = [TASK_IDLE, { kind: 'menu', at: AT }, { kind: 'confirmDelete' }, { kind: 'editing' }]
const EVENTS: TaskActionsEvent[] = [
  { type: 'openMenu', at: AT },
  { type: 'closeMenu' },
  { type: 'askDelete' },
  { type: 'closeDelete' },
  { type: 'edit' },
  { type: 'doneEditing' },
]
const step = (s: TaskActions, ...events: TaskActionsEvent[]) => events.reduce(taskActionsMachine.transition, s)

describe('task actions', () => {
  it('rejects every move the table does not list: nothing opens over the confirmation or the form', () => {
    const listed = new Set(taskActionsMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => taskActionsMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(24 - 10)
  })

  it('Delete… closes the menu, then asks; the answer ends idle', () => {
    const menu = step(TASK_IDLE, { type: 'openMenu', at: AT })
    expect(taskMenuAt(menu)).toEqual(AT)
    const asking = step(menu, { type: 'closeMenu' }, { type: 'askDelete' })
    expect(asking).toEqual({ kind: 'confirmDelete' })
    expect(step(asking, { type: 'closeDelete' }, { type: 'closeDelete' })).toBe(TASK_IDLE)
  })

  it('the edit form ends back on the detail', () => {
    expect(step(TASK_IDLE, { type: 'edit' }, { type: 'doneEditing' })).toBe(TASK_IDLE)
  })
})
