import { describe, expect, it } from 'bun:test'
import { SCHEDULER_LIST, schedulerViewMachine, viewedTaskId, type SchedulerView, type SchedulerViewEvent } from '@/components/SchedulerPanel/scheduler-view-state'
import { IllegalTransition } from '@/utils/machine'

const STATES: SchedulerView[] = [SCHEDULER_LIST, { kind: 'detail', taskId: 't1' }, { kind: 'create' }]
const EVENTS: SchedulerViewEvent[] = [{ type: 'select', taskId: 't2' }, { type: 'create' }, { type: 'back' }]

describe('scheduler view', () => {
  it('rejects every move the table does not list: the list has no Back', () => {
    const listed = new Set(schedulerViewMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => schedulerViewMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(1)
  })

  it('a task carries its id; the form and the list have none', () => {
    const detail = schedulerViewMachine.transition(SCHEDULER_LIST, { type: 'select', taskId: 't1' })
    expect(viewedTaskId(detail)).toBe('t1')
    expect(viewedTaskId(schedulerViewMachine.transition(detail, { type: 'create' }))).toBeNull()
    expect(schedulerViewMachine.transition(detail, { type: 'back' })).toBe(SCHEDULER_LIST)
  })
})
