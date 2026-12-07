/**
 * Automations' navigation, shared by the overlay and the canvas tab: the
 * view (``scheduler-view-state``) and the requests that move it from outside
 * (a sidebar row, the sidebar's "+", a deep link), taken once.
 */
import { useEffect, useReducer } from 'react'

import { NEW_SCHEDULED_TASK, useUIStore } from '@/stores/useUIStore'

import { SCHEDULER_LIST, schedulerViewStep, type SchedulerView, type SchedulerViewEvent } from './scheduler-view-state'

export function useSchedulerView({ takesRequests = true }: {
  /** Whether a request from outside moves it now (the overlay: while it is open). */
  takesRequests?: boolean
} = {}): [SchedulerView, (event: SchedulerViewEvent) => void] {
  const [schedulerView, sendView] = useReducer(schedulerViewStep, SCHEDULER_LIST)
  const focusTaskId = useUIStore((s) => s.scheduledTaskFocus)
  useEffect(() => {
    if (!takesRequests || !focusTaskId) return
    sendView(focusTaskId === NEW_SCHEDULED_TASK ? { type: 'create' } : { type: 'select', taskId: focusTaskId })
    useUIStore.getState().focusScheduledTask(null)
  }, [focusTaskId, takesRequests])
  return [schedulerView, sendView]
}
