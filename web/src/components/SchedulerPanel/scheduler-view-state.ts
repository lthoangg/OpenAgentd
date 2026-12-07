import { defineMachine } from '@/utils/machine'

/**
 * Where Automations is (``useSchedulerView``, for the overlay and the
 * canvas tab).
 *
 * - ``list``: the list. Beside it, a desktop overlay shows the first task.
 * - ``detail``: the task ``taskId``.
 * - ``create``: the New automation form.
 *
 * Leaving a form that holds a draft goes through the draft guard first; the
 * machine only takes the move once it is allowed.
 */
export type SchedulerView =
  | { kind: 'list' }
  | { kind: 'detail'; taskId: string }
  | { kind: 'create' }

export type SchedulerViewEvent =
  | { type: 'select'; taskId: string }
  | { type: 'create' }
  /** Back to the list: Back, a saved form, a closed or deleted task. */
  | { type: 'back' }

export const SCHEDULER_LIST: SchedulerView = { kind: 'list' }

const select = (_: SchedulerView, e: { taskId: string }): SchedulerView => ({ kind: 'detail', taskId: e.taskId })
const create = (): SchedulerView => ({ kind: 'create' })
const back = (): SchedulerView => SCHEDULER_LIST

export const schedulerViewMachine = defineMachine<SchedulerView, SchedulerViewEvent>('scheduler view', {
  list: { select, create },
  detail: { select, create, back },
  // A desktop overlay's form stays after a save or a closed task: New again.
  create: { select, create, back },
})

export const schedulerViewStep = (s: SchedulerView, e: SchedulerViewEvent): SchedulerView => schedulerViewMachine.transition(s, e)

/** The task the view is on, if it is on one. */
export const viewedTaskId = (s: SchedulerView): string | null => (s.kind === 'detail' ? s.taskId : null)
