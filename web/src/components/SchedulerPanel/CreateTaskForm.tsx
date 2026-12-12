import { useState, useEffect } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { Button } from '@/components/ui/button'
import { useScheduledTasksQuery } from '@/queries'
import { Callout } from '@/components/ui/callout'
import { createTaskDefaults, validateTaskValues } from './taskForm'
import { useTaskFieldErrors } from './useTaskFieldErrors'
import { useTaskSave } from './useTaskSave'
import { TaskFields, TaskPageButton, pageWithErrors, type TaskFormPage } from './TaskFields'
import { useAgentStore } from '@/stores/useAgentStore'
import { SchedulerBackButton, useSchedulerFooterSafeArea, useSchedulerPaneHeaderClass } from './chrome'
import { advanceFocusOnEnter } from './formNavigation'
import { cn } from '@/lib/utils'

export function CreateTaskForm({
  contextWorkspace,
  onSuccess,
  onBack,
  hostTitled = false,
}: {
  contextWorkspace: string | null
  onSuccess: () => void
  /** Stacked hosts (the dock) get a leading back arrow to the task list. */
  onBack?: () => void
  /** The host header already says "New automation" (the phone overlay): skip the pane header. */
  hostTitled?: boolean
}) {
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const defaults = createTaskDefaults(contextWorkspace, localTz)
  const headerClass = useSchedulerPaneHeaderClass()
  const footerSafeArea = useSchedulerFooterSafeArea()
  const [page, setPage] = useState<TaskFormPage>('main')

  const currentSessionId = useAgentStore((state) => state.sessionId)
  const currentSessionTitle = useAgentStore((state) => state.sessionTitle)
  const activeSessionWorkspace = useAgentStore((state) => state._workspace)

  const { data: existing } = useScheduledTasksQuery()
  const form = useForm({
    defaultValues: defaults,
    onSubmit: () => {},
  })
  const values = useStore(form.store, (state) => state.values)
  const { formRef, fieldErrors, validateForSubmit, resetErrors } = useTaskFieldErrors(values)
  const { save, error, pending, editing } = useTaskSave(values, defaults)
  const validationSummary = Object.values(fieldErrors)[0]
  const isSessionCompatible =
    !!currentSessionId &&
    values.workspace === activeSessionWorkspace

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const submitValues = form.state.values
    if (!validateForSubmit(submitValues)) {
      setPage(pageWithErrors(validateTaskValues(submitValues), page))
      return
    }
    // Task names are unique: a name written from the prompt steps past the ones taken.
    const takenSlugs = existing?.tasks.map((task) => task.slug) ?? []
    save(form, localTz, currentSessionId, () => {
      form.reset()
      resetErrors()
      setPage('main')
      onSuccess()
    }, takenSlugs)
  }

  useEffect(() => {
    if (!isSessionCompatible && values.sessionType === 'current') {
      form.setFieldValue('sessionType', 'new')
    }
  }, [form, isSessionCompatible, values.sessionType])

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-(--bg-page)">
      {/* Header */}
      {!hostTitled && (
        <div className={headerClass}>
          <div className="flex items-center gap-2">
            {onBack && <SchedulerBackButton onClick={onBack} />}
            <h2 className="text-title font-semibold text-(--color-text)">{editing ? 'Edit automation' : 'New automation'}</h2>
          </div>
        </div>
      )}

      {/* Form */}
      <form ref={formRef} onSubmit={handleSubmit} onKeyDown={advanceFocusOnEnter} className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-6 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y px-4 py-5 @xl:px-6 @xl:py-6">
          <TaskFields
            idPrefix="task"
            mode={editing ? 'edit' : 'create'}
            nameReadOnly={pending}
            page={page}
            values={values}
            set={(key, value) => form.setFieldValue(key, value as never)}
            fieldErrors={fieldErrors}
            localTz={localTz}
            currentSessionTitle={currentSessionTitle}
            sessionCompatible={isSessionCompatible}
          />

          {/* Error message */}
          {validationSummary && <p role="alert" className="sr-only">Please correct the highlighted fields.</p>}
          {error && (
            <Callout tone="error" role="alert">{error}</Callout>
          )}
        </div>

        {/* Submit */}
        <div className={cn('flex shrink-0 items-center justify-end gap-3 border-t border-(--color-border-subtle) bg-(--bg-sidebar) px-4 py-3 @xl:px-6', footerSafeArea)}>
          <TaskPageButton page={page} onChange={setPage} />
          <Button
            type="submit"
            variant="primary"
            pending={pending}
            className="flex-1 md:min-w-28 md:flex-none"
          >
            Save
          </Button>
        </div>
      </form>
    </div>
  )
}
