/**
 * ConfirmDialog — the one confirmation for actions that cannot be undone
 * (DESIGN.md → Overlays & Dialogs). Title says what happens, the
 * description says what is lost, Cancel sits before the confirm action, and
 * the confirm action is `danger` unless `tone="default"`.
 *
 * Controlled: the caller owns `open`. `onConfirm` may return a promise; the
 * confirm button shows a spinner and stays disabled until it settles, and
 * the dialog closes only when it resolves. When it rejects, the dialog stays
 * open with the button ready again; the caller shows the failure.
 *
 * The words are the ones it opened with until it is gone: a caller's title
 * usually names the thing being confirmed, and the caller forgets that thing
 * as the dialog closes, while the dialog is still on screen fading out.
 *
 * Default button, as in native alerts: a non-destructive confirm takes focus,
 * so Enter confirms; a destructive one never does: Cancel takes focus, so
 * Enter cancels and the destructive action always needs its own press.
 *
 * On a phone it is an alert (see ``ui/dialog``): a centred 270px card, Cancel
 * and the action side by side under a hairline, the destructive action in red
 * text. ``tone="danger"`` is that destructive action.
 */
import { useRef, useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { mediumHapticFeedback } from '@/lib/haptics'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  confirmLabel: string
  cancelLabel?: string
  tone?: 'danger' | 'default'
  onConfirm: () => void | Promise<unknown>
  /** Holds the confirm off until the caller's condition is met ("I have my recovery code"). */
  confirmDisabled?: boolean
  /** More to read before deciding (a status line), between the words and the buttons. */
  children?: ReactNode
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  onConfirm,
  confirmDisabled = false,
  children,
}: ConfirmDialogProps) {
  const [pending, setPending] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const words = useRef({ title, description, confirmLabel })
  if (open) words.current = { title, description, confirmLabel }
  const shown = words.current

  const confirm = async () => {
    // A phone thumps once as a destructive action is confirmed (`lib/haptics`).
    if (tone === 'danger') mediumHapticFeedback()
    setPending(true)
    try {
      await onConfirm()
      onOpenChange(false)
    } catch {
      // Stays open; the caller shows what went wrong.
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next) }}>
      <DialogContent showCloseButton={false} alert initialFocus={tone === 'danger' ? cancelRef : confirmRef}>
        <DialogHeader>
          <DialogTitle>{shown.title}</DialogTitle>
          {shown.description && <DialogDescription>{shown.description}</DialogDescription>}
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button ref={cancelRef} type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={pending}>
            {cancelLabel}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={() => { void confirm() }}
            disabled={pending || confirmDisabled}
          >
            {pending && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
            {shown.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
