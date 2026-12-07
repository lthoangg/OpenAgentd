import { ConfirmDialog } from '@/components/ui/confirm-dialog'

/**
 * ⌘W on a terminal with a running shell, or Close Others / Close to the
 * Right sweeping some up: stopping a shell cannot be undone. The shared
 * ConfirmDialog focuses Cancel, so a reflex Enter (⌘W, Enter) never stops a
 * running shell, and the action is busy after its first press.
 */
export function CloseTerminalDialog({ open, title, count = 1, onConfirm, onCancel }: {
  open: boolean
  title: string
  /** Running terminals being closed; more than one changes the wording. */
  count?: number
  onConfirm: () => void | Promise<unknown>
  onCancel: () => void
}) {
  const many = count > 1
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => { if (!next) onCancel() }}
      title={many ? `Close ${count} terminals?` : 'Close terminal?'}
      description={many
        ? `${title} are still running. Closing them stops their shells and anything running in them.`
        : `${title} is still running. Closing it stops the shell and anything running in it.`}
      confirmLabel={many ? 'Close terminals' : 'Close terminal'}
      onConfirm={onConfirm}
    />
  )
}
