import { useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  useScheduledTasksQuery,
} from '@/queries'
import { useIsMobile } from '@/hooks/use-mobile'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useComputerName } from '@/hooks/use-computer-name'
import { computerMidSentence } from '@/lib/app-backend'
import { AppOverlay, OVERLAY_MAX_WIDTH, OverlayHeader, SHEET_BAR_BUTTON_CLASS } from '@/components/ui/app-overlay'
import { Button } from '@/components/ui/button'
import { CreateTaskForm } from './SchedulerPanel/CreateTaskForm'
import { TaskDetailView } from './SchedulerPanel/TaskDetailView'
import { TaskListPane } from './SchedulerPanel/TaskListPane'
import { useSchedulerDraftGuard } from './SchedulerPanel/draftGuard'
import { viewedTaskId } from './SchedulerPanel/scheduler-view-state'
import { useSchedulerView } from './SchedulerPanel/useSchedulerView'

interface SchedulerPanelProps {
  open: boolean
  onClose: () => void
  /** Workspace inherited from the surrounding chat view. */
  contextWorkspace?: string | null
}

export function SchedulerPanel({
  open,
  onClose,
  contextWorkspace = null,
}: SchedulerPanelProps) {
  const isMobile = useIsMobile()
  // Everything below that would unmount a Create/Edit form goes through
  // `guard`; a successful submit (`onSuccess`) does not.
  const { guard, provide } = useSchedulerDraftGuard()
  const close = () => guard(onClose)
  const navigate = useNavigate()
  // A run opens in the chat: the overlay closes over it.
  const openSession = (sessionId: string) => guard(() => {
    onClose()
    void navigate({ to: '/$sessionId', params: { sessionId } })
  })

  // The list, a task, or the New form (scheduler-view-state). A phone shows
  // one of them; a desktop shows the list beside a task or the form.
  const [view, sendView] = useSchedulerView({ takesRequests: open })
  // The detail / create pane, so an empty list's "New task" can reach its form.
  const detailRef = useRef<HTMLDivElement>(null)

  const tasksQuery = useScheduledTasksQuery()
  const computerLine = `On ${computerMidSentence(useComputerName().name)}. They run while it is awake, with or without a window.`
  const { refetch: refetchTasks } = tasksQuery

  useEffect(() => {
    if (open) {
      refetchTasks()
    }
  }, [open, refetchTasks])

  const tasks = tasksQuery.data?.tasks ?? []

  // Desktop shows a task, not an empty form: the first one until the user
  // picks another or asks for "New task" (also when the picked one is gone).
  const viewedTask = tasks.find((t) => t.id === viewedTaskId(view)) ?? null
  const selectedTask = viewedTask ?? (!isMobile && view.kind !== 'create' ? tasks[0] ?? null : null)
  const selectedTaskId = selectedTask?.id ?? null

  const handleSelectTask = (id: string) => guard(() => sendView({ type: 'select', taskId: id }))

  // A closed, deleted or saved task: a phone goes back to the list, a
  // desktop to the New form beside it.
  const handleCloseDetail = () => sendView(isMobile ? { type: 'back' } : { type: 'create' })

  const handleTaskDeleted = (id: string) => {
    if (selectedTaskId === id) handleCloseDetail()
  }

  const handleOpenCreate = () => guard(() => sendView({ type: 'create' }))

  const handleBackToList = () => guard(() => sendView({ type: 'back' }))

  const showList = !isMobile || view.kind === 'list'
  // A phone's list carries a large title, as Sessions and Settings do (mockup J9).
  const phone = useIsPhone()
  // A phone editing a task: the bar's ‹ (and Back) leaves the form for the
  // task, through the unsaved-changes check. An open form (edit or create)
  // has no Done beside its Save.
  const [editCancel, setEditCancel] = useState<(() => void) | null>(null)
  const leaveEdit = isMobile && editCancel ? () => guard(editCancel) : null
  const largeTitle = phone && view.kind === 'list'
  const showDetail = !isMobile || view.kind !== 'list'

  return (
    <AppOverlay
      open={open}
      onClose={close}
      // A phone's Back (Escape here) leaves a task for the list before it
      // closes the sheet, as the ‹ does.
      onEscape={leaveEdit ?? (isMobile && view.kind !== 'list' ? handleBackToList : undefined)}
      label="Automations"
      maxWidth={OVERLAY_MAX_WIDTH.split}
    >
      {provide(<>
      <OverlayHeader
        title={
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">
              {isMobile && view.kind === 'create'
                ? 'New automation'
                : isMobile && view.kind === 'detail'
                  ? (selectedTask?.name ?? 'Automation')
                  : largeTitle ? '' : 'Automations'}
            </span>
          </span>
        }
        subtitle={
          !largeTitle && (!isMobile || view.kind === 'list') ? computerLine : undefined
        }
        onClose={phone && (leaveEdit || view.kind === 'create') ? undefined : close}
        closeLabel="Close automations"
        back={leaveEdit
          ? { label: selectedTask?.name ?? 'Automation', onBack: leaveEdit, ariaLabel: 'Back to the automation' }
          : isMobile && view.kind !== 'list'
            ? { label: 'Automations', onBack: handleBackToList, ariaLabel: 'Back to automations' }
            : undefined}
        actions={
          <>
            {!isMobile && tasks.length > 0 && view.kind !== 'create' && (
              <Button size="sm" className="md:h-7" onClick={handleOpenCreate}>
                New
              </Button>
            )}
            {isMobile && view.kind === 'list' && (
              // A plain bar button beside Done, as every sheet's bar has, not a filled pill.
              <Button type="button" variant={phone ? 'quiet' : 'secondary'} size={phone ? 'trigger' : 'sm'} onClick={handleOpenCreate} className={phone ? `${SHEET_BAR_BUTTON_CLASS} px-1 text-xs` : undefined}>
                New
              </Button>
            )}
          </>
        }
      />

      {/* Main content */}
      <div className="flex flex-1 overflow-hidden">
        {/* List panel */}
        {showList && (
          <div className={`flex flex-col bg-(--bg-sidebar) ${isMobile ? 'w-full' : 'w-96 shrink-0 border-r border-(--color-border)'}`}>
            {largeTitle && (
              <div className="px-4 pt-2 pb-2">
                <h1 className="text-large-title font-semibold text-(--color-text)">Automations</h1>
                <p className="text-xs text-pretty text-(--color-text-muted)">{computerLine}</p>
              </div>
            )}
            <TaskListPane
              tasks={tasks}
              isLoading={tasksQuery.isLoading}
              isError={tasksQuery.isError}
              onRetry={() => void refetchTasks()}
              selectedTaskId={selectedTaskId}
              onSelect={handleSelectTask}
              onDeleted={handleTaskDeleted}
              retrying={tasksQuery.isFetching}
              contextWorkspace={contextWorkspace}
              // A phone's header has New. The desktop overlay hides its New
              // beside an empty list and shows the form: go to its first field.
              onCreate={isMobile ? undefined : () => detailRef.current?.querySelector<HTMLElement>('#task-prompt')?.focus()}
            />
          </div>
        )}

        {/* Detail / Create panel */}
        {showDetail && (
          // Container, not viewport, breakpoints: the same forms render in
          // the review dock's Schedule tab at a fraction of the window.
          <div ref={detailRef} className="@container flex flex-1 flex-col overflow-hidden">
            {selectedTask && (!isMobile || view.kind === 'detail') ? (
              <TaskDetailView
                key={selectedTask.id}
                task={selectedTask}
                onClose={() => guard(handleCloseDetail)}
                hostTitled={isMobile}
                onOpenSession={openSession}
                onEditing={(cancel) => setEditCancel(() => cancel)}
              />
            ) : (
              <CreateTaskForm
                key={`create-${contextWorkspace ?? ''}`}
                contextWorkspace={contextWorkspace}
                onSuccess={handleCloseDetail}
                hostTitled={isMobile}
              />
            )}
          </div>
        )}
      </div>
      </>)}
    </AppOverlay>
  )
}
