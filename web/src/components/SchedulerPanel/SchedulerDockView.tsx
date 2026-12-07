/**
 * SchedulerDockView: the Automations canvas tab (desktop, and phones with a
 * workspace, where the canvas is a sheet).
 *
 * The dock is too narrow for the overlay's list + detail split, so panes
 * stack: list → detail or create, with a back arrow in each pane header.
 * Lists tasks from every workspace; new tasks default to the chat's
 * workspace.
 */
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { useScheduledTasksQuery } from '@/queries'
import { useComputerName } from '@/hooks/use-computer-name'
import { NEW_SCHEDULED_TASK, useUIStore } from '@/stores/useUIStore'
import { CreateTaskForm } from './CreateTaskForm'
import { TaskDetailView } from './TaskDetailView'
import { TaskListPane } from './TaskListPane'
import { SchedulerChromeContext } from './chrome'
import { useSchedulerDraftGuard } from './draftGuard'
import { computerMidSentence } from '@/lib/app-backend'

type Pane = 'list' | 'detail' | 'create'

export function SchedulerDockView({ contextWorkspace }: { contextWorkspace: string | null }) {
  const [pane, setPane] = useState<Pane>('list')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const tasksQuery = useScheduledTasksQuery()
  const { refetch } = tasksQuery
  const focusTaskId = useUIStore((s) => s.scheduledTaskFocus)
  const { guard, provide } = useSchedulerDraftGuard()
  const computer = useComputerName().name

  // Same freshness rule as the overlay: opening the view re-reads the list.
  useEffect(() => {
    void refetch()
  }, [refetch])

  useEffect(() => {
    if (!focusTaskId) return
    // The sidebar's Scheduled "+" asks for the create form.
    if (focusTaskId === NEW_SCHEDULED_TASK) {
      setSelectedTaskId(null)
      setPane('create')
    } else {
      setSelectedTaskId(focusTaskId)
      setPane('detail')
    }
    useUIStore.getState().focusScheduledTask(null)
  }, [focusTaskId])

  const tasks = tasksQuery.data?.tasks ?? []
  const selectedTask = selectedTaskId ? tasks.find((task) => task.id === selectedTaskId) ?? null : null

  const backToList = () => {
    setSelectedTaskId(null)
    setPane('list')
  }
  const guardedBackToList = () => guard(backToList)

  return (
    <SchedulerChromeContext.Provider value="dock">
      {provide(
      <div className="@container flex h-full min-h-0 flex-col">
        {/* Each pane crossfades in at `fast` when it replaces another (design/motion.md); the detail fades itself. */}
        {pane === 'detail' && selectedTask ? (
          <div key={`detail-${selectedTask.id}`} data-pane="detail" className="flex min-h-0 flex-1 flex-col">
            <TaskDetailView task={selectedTask} onClose={guardedBackToList} closeMode="back" />
          </div>
        ) : pane === 'create' ? (
          <div key="create" data-pane="create" className="oa-fade-in-fast flex min-h-0 flex-1 flex-col">
            <CreateTaskForm
              key={`create-${contextWorkspace ?? ''}`}
              contextWorkspace={contextWorkspace}
              onSuccess={backToList}
              onBack={guardedBackToList}
            />
          </div>
        ) : (
          <div key="list" data-pane="list" className="oa-fade-in-fast flex min-h-0 flex-1 flex-col">
            {/* The toolbar's New is the one way to a new automation: the empty list offers none of its own.
                Where they run is the title line, with New on it; when they run is the line under it,
                so a narrow canvas wraps the sentence, not the button's row. */}
            <CanvasToolbar
              className="items-start py-1.5 pr-2"
              actions={
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    setSelectedTaskId(null)
                    setPane('create')
                  }}
                >
                  New
                </Button>
              }
            >
              <div className="min-w-0 flex-1">
                <p className="flex min-h-6 items-center text-xs text-(--color-text)">On {computerMidSentence(computer)}</p>
                <p className="text-meta text-pretty text-(--color-text-muted)">They run while it is awake, with or without a window.</p>
              </div>
            </CanvasToolbar>
            <div className="flex min-h-0 flex-1 flex-col">
              <TaskListPane
                tasks={tasks}
                isLoading={tasksQuery.isLoading}
                isError={tasksQuery.isError}
                onRetry={() => void refetch()}
                retrying={tasksQuery.isFetching}
                selectedTaskId={selectedTaskId}
                onSelect={(id) => {
                  setSelectedTaskId(id)
                  setPane('detail')
                }}
                onDeleted={(id) => {
                  if (selectedTaskId === id) backToList()
                }}
                searchKey="scheduler-dock-task-search"
              />
            </div>
          </div>
        )}
      </div>,
      )}
    </SchedulerChromeContext.Provider>
  )
}
