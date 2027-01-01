/**
 * The menu of a scheduled task's actions, in words only: Run now, Pause / Resume,
 * Copy ID (the name the agent's schedule tool uses; Full detail only), and
 * Delete… last, in the destructive style. One menu for a row's ⋯, a
 * right-click, a long press, and the ⋯ in the task's detail header. A host
 * leaves out the actions it already shows as buttons (the detail header has
 * Run now of its own) by not passing their handler.
 */
import type { ScheduledTaskResponse } from '@/api/types'
import { ContextMenu } from '@/components/ui/menu/context-menu'
import { MenuAction } from '@/components/ui/menu/menu-action'
import { copyText } from '@/lib/copy-text'
import { useSimpleDetail } from '@/stores/useDisplayPrefsStore'

/** Width the menu is laid out for, so it opens right-aligned under a ⋯ button. */
export const TASK_ACTIONS_MENU_WIDTH = 176

/** Where to open the menu so it hangs right-aligned under `button`. */
export function taskActionsMenuPoint(button: HTMLElement): { x: number; y: number } {
  const rect = button.getBoundingClientRect()
  return { x: rect.right - TASK_ACTIONS_MENU_WIDTH, y: rect.bottom + 2 }
}

export function TaskActionsMenu({
  task,
  at,
  onDismiss,
  onRun,
  runPending = false,
  onTogglePause,
  pausePending = false,
  onDelete,
}: {
  task: ScheduledTaskResponse
  at: { x: number; y: number }
  onDismiss: () => void
  onRun?: () => void
  runPending?: boolean
  onTogglePause?: () => void
  pausePending?: boolean
  /** Opens the delete confirmation. */
  onDelete: () => void
}) {
  const paused = task.status === 'paused'
  const simple = useSimpleDetail()
  return (
    <ContextMenu at={at} label={`Actions for ${task.name}`} onDismiss={onDismiss} className="min-w-44">
      {onRun && (
        <MenuAction onDismiss={onDismiss} onSelect={onRun} disabled={runPending}>
          Run now
        </MenuAction>
      )}
      {onTogglePause && (
        <MenuAction onDismiss={onDismiss} onSelect={onTogglePause} disabled={pausePending}>
          {paused ? 'Resume' : 'Pause'}
        </MenuAction>
      )}
      {!simple && <MenuAction onDismiss={onDismiss} onSelect={() => { void copyText(task.slug) }}>Copy ID</MenuAction>}
      <MenuAction onDismiss={onDismiss} onSelect={onDelete} danger>
        Delete…
      </MenuAction>
    </ContextMenu>
  )
}
