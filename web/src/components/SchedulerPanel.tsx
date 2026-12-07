import { useEffect, useRef, useState } from 'react'
import {
  useScheduledTasksQuery,
} from '@/queries'
import { useIsMobile } from '@/hooks/use-mobile'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useComputerName } from '@/hooks/use-computer-name'
import { computerMidSentence } from '@/lib/app-backend'
import { NEW_SCHEDULED_TASK, useUIStore } from '@/stores/useUIStore'
import { AppOverlay, OVERLAY_MAX_WIDTH, OverlayHeader } from '@/components/ui/app-overlay'
import { Button } from '@/components/ui/button'
import { CreateTaskForm } from './SchedulerPanel/CreateTaskForm'
import { TaskDetailView } from './SchedulerPanel/TaskDetailView'
import { TaskListPane } from './SchedulerPanel/TaskListPane'
import { useSchedulerDraftGuard } from './SchedulerPanel/draftGuard'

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

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [mobilePane, setMobilePane] = useState<'list' | 'detail' | 'create'>('list')
  // Desktop shows a task, not an empty form: the first one until the user
  // picks another or asks for "New task".
  const [creating, setCreating] = useState(false)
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

  const selectedTask = selectedTaskId ? tasks.find((t) => t.id === selectedTaskId) : null

  // Desktop opens on the first task's detail rather than an empty form.
  const firstTaskId = tasks[0]?.id ?? null
  useEffect(() => {
    if (!open || isMobile || creating || selectedTask || firstTaskId === null) return
    setSelectedTaskId(firstTaskId)
  }, [open, isMobile, creating, selectedTask, firstTaskId])

  const focusTaskId = useUIStore((s) => s.scheduledTaskFocus)
  useEffect(() => {
    if (!open || !focusTaskId) return
    if (focusTaskId === NEW_SCHEDULED_TASK) {
      setCreating(true)
      setSelectedTaskId(null)
      if (isMobile) setMobilePane('create')
    } else {
      setSelectedTaskId(focusTaskId)
      if (isMobile) setMobilePane('detail')
    }
    useUIStore.getState().focusScheduledTask(null)
  }, [focusTaskId, isMobile, open])

  const handleSelectTask = (id: string) => guard(() => {
    setCreating(false)
    setSelectedTaskId(id)
    if (isMobile) setMobilePane('detail')
  })

  const handleCloseDetail = () => {
    setSelectedTaskId(null)
    setCreating(true)
    if (isMobile) setMobilePane('list')
  }

  const handleTaskDeleted = (id: string) => {
    if (selectedTaskId === id) handleCloseDetail()
  }

  const handleOpenCreate = () => guard(() => {
    setCreating(true)
    setSelectedTaskId(null)
    if (isMobile) setMobilePane('create')
  })

  const handleBackToList = () => guard(() => {
    setMobilePane('list')
  })

  const showList = !isMobile || mobilePane === 'list'
  // A phone's list carries a large title, as Sessions and Settings do (mockup J9).
  const largeTitle = useIsPhone() && mobilePane === 'list'
  const showDetail = !isMobile || mobilePane === 'detail' || mobilePane === 'create'

  return (
    <AppOverlay
      open={open}
      onClose={close}
      // A phone's Back (Escape here) leaves a task for the list before it
      // closes the sheet, as the ‹ does.
      onEscape={isMobile && mobilePane !== 'list' ? () => guard(handleBackToList) : undefined}
      label="Automations"
      maxWidth={OVERLAY_MAX_WIDTH.split}
    >
      {provide(<>
      <OverlayHeader
        title={
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">
              {isMobile && mobilePane === 'create'
                ? 'New automation'
                : isMobile && mobilePane === 'detail'
                  ? (selectedTask?.name ?? 'Automation')
                  : largeTitle ? '' : 'Automations'}
            </span>
          </span>
        }
        subtitle={
          !largeTitle && (!isMobile || mobilePane === 'list') ? computerLine : undefined
        }
        onClose={close}
        closeLabel="Close automations"
        back={isMobile && mobilePane !== 'list'
          ? { label: 'Automations', onBack: handleBackToList, ariaLabel: 'Back to automations' }
          : undefined}
        actions={
          <>
            {!isMobile && tasks.length > 0 && (selectedTaskId !== null || !creating) && (
              <Button size="sm" className="md:h-7" onClick={handleOpenCreate}>
                New
              </Button>
            )}
            {isMobile && mobilePane === 'list' && (
              <Button size="sm" onClick={handleOpenCreate}>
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
                <h1 className="text-large-title font-bold text-(--color-text)">Automations</h1>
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
            {selectedTask && (!isMobile || mobilePane === 'detail') ? (
              <TaskDetailView
                key={selectedTask.id}
                task={selectedTask}
                onClose={() => guard(handleCloseDetail)}
                hostTitled={isMobile}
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
