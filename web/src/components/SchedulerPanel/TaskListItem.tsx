import { useRef } from 'react'
import { Loader2, MoreHorizontal } from 'lucide-react'
import { ActionSheet } from '@/components/ui/action-sheet'
import { useTouchFirst } from '@/hooks/use-touch-first'
import { useLongPress } from '@/hooks/use-long-press'
import type { ScheduledTaskResponse } from '@/api/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePauseScheduledTaskMutation, useResumeScheduledTaskMutation, useTriggerScheduledTaskMutation } from '@/queries'
import { useIsMobile } from '@/hooks/use-mobile'
import { usePlatform } from '@/hooks/use-platform'
import { isMobileApp } from '@/lib/mobile-app'
import { mediumHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { ROW_ACTION, listRowSurface } from '@/components/ui/list-row'
import { TEXT } from '@/components/ui/panel-tokens'
import { automationSummary } from './utils'
import { Switch } from '@/components/ui/switch'
import { Chip } from '@/components/ui/chip'
import { DeleteTaskDialog } from './DeleteTaskDialog'
import { copyText } from '@/lib/copy-text'
import { useSimpleDetail } from '@/stores/useDisplayPrefsStore'
import { useTaskActions } from './useTaskActions'
import { TaskActionsMenu, taskActionsMenuPoint } from './TaskActionsMenu'

export function TaskListItem({
  task,
  isSelected,
  onSelect,
  onDeleted,
  showWorkspace = true,
}: {
  task: ScheduledTaskResponse
  isSelected: boolean
  onSelect: () => void
  onDeleted: () => void
  /** Name the workspace in the row's line; off under a heading that names it. */
  showWorkspace?: boolean
}) {
  const pauseMutation = usePauseScheduledTaskMutation()
  const resumeMutation = useResumeScheduledTaskMutation()
  const triggerMutation = useTriggerScheduledTaskMutation()
  const isMobile = useIsMobile()
  const simple = useSimpleDetail()
  const isTauriMobile = isMobileApp(usePlatform())
  // The ⋯ menu or the delete confirmation, one at a time (task-actions-state).
  const actions = useTaskActions()
  const actionsPoint = actions.menuAt
  // A phone's menu is an action sheet, from ⋯ or a long press alike.
  const phoneSheet = useTouchFirst() && isMobile
  // A finger held on the row opens the menu where it went down.
  const pressPoint = useRef({ x: 0, y: 0 })
  const longPress = useLongPress(isMobile && isTauriMobile, () => {
    mediumHapticFeedback()
    actions.openMenu(pressPoint.current)
  })

  const triggerTask = () => triggerMutation.mutate(task.slug)
  const togglePaused = () => {
    if (task.status === 'paused') resumeMutation.mutate(task.slug)
    else pauseMutation.mutate(task.slug)
  }

  const actionPending = triggerMutation.isPending || pauseMutation.isPending || resumeMutation.isPending

  return (
    <>
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onSelect()
      }}
      onContextMenu={(event) => {
        if (isTauriMobile) return
        event.preventDefault()
        actions.openMenu({ x: event.clientX, y: event.clientY })
      }}
      // A hold opens the menu, and its release's click opens nothing (use-long-press.ts).
      onPointerDown={(event) => {
        pressPoint.current = { x: event.clientX, y: event.clientY }
        longPress.onPointerDown(event)
      }}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={longPress.onPointerUp}
      onPointerCancel={longPress.onPointerCancel}
      onPointerLeave={longPress.onPointerLeave}
      aria-current={isSelected || undefined}
      className={cn(
        'group relative min-h-16 w-full px-4 py-3 text-left transition-colors focus-visible:ring-inset',
        listRowSurface(isSelected),
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {/* The name, then what needs the user or is happening now: a run
              waiting on them, or one at work. The slug is the detail's
              (Full detail), never the row's. */}
          <p className="flex min-w-0 items-center gap-2">
            <span className={cn('truncate', TEXT.label)}>{task.name}</span>
            {task.runs?.needs_you
              ? <Chip tone="warning" dot className="shrink-0">Needs you</Chip>
              : task.runs?.running || task.status === 'running'
                ? <Chip spinner className="shrink-0">Running</Chip>
                : null}
          </p>

          {/* One line, in words (gallery page 8): when, where, how the last run went. */}
          <p data-schedule-label="" className={cn('mt-1 truncate', TEXT.hint)}>{automationSummary(task, Date.now(), { workspace: showWorkspace })}</p>

          {task.last_error && (
            <p className="mt-1 truncate text-meta text-(--color-error)" title={task.last_error}>
              {task.last_error}
            </p>
          )}
        </div>

        {/* On / off in one click or tap, then one ⋯ on every platform (24px,
            36px on touch) for Run now, Pause / Resume and Delete in words:
            the same menu as a right-click or a long press. It shows a
            spinner while one runs. */}
        <div className="-mr-2 flex shrink-0 items-center gap-2">
          {/* The row's click still opens the task; the switch's does not. */}
          <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="flex">
            <Switch
              checked={task.status !== 'paused'}
              onCheckedChange={togglePaused}
              disabled={pauseMutation.isPending || resumeMutation.isPending}
              // A name that holds in both states ("X on" was wrong once off).
              aria-label={`Run ${task.name} on schedule`}
            />
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    actions.openMenu(taskActionsMenuPoint(e.currentTarget))
                  }}
                  // Enter and Space here must not reach the row, which would open the task.
                  onKeyDown={(e) => e.stopPropagation()}
                  className={ROW_ACTION}
                  aria-haspopup="menu"
                  aria-label={`More actions for ${task.name}`}
                >
                  {actionPending
                    ? <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    : <MoreHorizontal size={16} aria-hidden="true" />}
                </button>
              }
            />
            <TooltipContent>Run now, pause or delete</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
    {phoneSheet ? (
      <ActionSheet
        open={actionsPoint !== null}
        onClose={actions.closeMenu}
        title={task.name}
        items={[
          { id: 'run', label: 'Run now', disabled: triggerMutation.isPending, run: triggerTask },
          task.status === 'paused'
            ? { id: 'resume', label: 'Resume', run: togglePaused }
            : { id: 'pause', label: 'Pause', run: togglePaused },
          ...(simple ? [] : [{ id: 'copy-id', label: 'Copy ID', run: () => { void copyText(task.slug) } }]),
          { id: 'delete', label: 'Delete…', danger: true, separatorBefore: true, run: actions.askDelete },
        ]}
      />
    ) : actionsPoint && (
      <TaskActionsMenu
        task={task}
        at={actionsPoint}
        onDismiss={actions.closeMenu}
        onRun={triggerTask}
        runPending={triggerMutation.isPending}
        onTogglePause={togglePaused}
        pausePending={pauseMutation.isPending || resumeMutation.isPending}
        onDelete={actions.askDelete}
      />
    )}
    <DeleteTaskDialog
      task={task}
      open={actions.confirmingDelete}
      onOpenChange={actions.setConfirmingDelete}
      onDeleted={onDeleted}
    />
    </>
  )
}
