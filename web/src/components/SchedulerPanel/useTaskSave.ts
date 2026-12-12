import { useRef, useState } from 'react'
import type { ScheduledTaskResponse } from '@/api/types'
import { useCreateScheduledTaskMutation, useUpdateScheduledTaskMutation } from '@/queries'
import { taskValuesChanged, useReportSchedulerDraft } from './draftGuard'
import { toCreatePayload, toUpdatePayload, type TaskFormValues } from './taskForm'

/** A successful save belongs to the submitted draft, not edits made while it was in flight. */
export function useTaskSave(values: TaskFormValues, defaults: TaskFormValues, taskSlug?: string) {
  const create = useCreateScheduledTaskMutation()
  const update = useUpdateScheduledTaskMutation()
  const [saved, setSaved] = useState<{ slug: string; values: TaskFormValues } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(false)
  const slug = saved?.slug ?? taskSlug
  useReportSchedulerDraft(taskValuesChanged(values, saved?.values ?? defaults))

  function save(
    form: { state: { values: TaskFormValues } },
    localTz: string,
    sessionId: string | null,
    onSuccess: () => void,
    takenSlugs?: string[],
  ) {
    // Two submit events can arrive before the pending button renders.
    if (submitting.current) return
    submitting.current = true
    setError(null)
    const submitted = form.state.values
    const callbacks = {
      onSuccess: (task: ScheduledTaskResponse) => {
        submitting.current = false
        if (taskValuesChanged(form.state.values, submitted)) {
          // After a create, the next Save updates this task instead of creating a second one.
          setSaved({ slug: task.slug, values: submitted })
          return
        }
        setSaved(null)
        onSuccess()
      },
      onError: (err: Error) => {
        submitting.current = false
        setError(err instanceof Error ? err.message : slug ? "Couldn't update the automation" : "Couldn't create the automation")
      },
    }
    if (slug) update.mutate({ slug, body: toUpdatePayload(submitted, localTz, sessionId) }, callbacks)
    else create.mutate(toCreatePayload(submitted, localTz, sessionId, takenSlugs), callbacks)
  }

  return { save, error, pending: create.isPending || update.isPending, editing: !!slug }
}
