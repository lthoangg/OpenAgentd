/**
 * Steering while a question waits (gallery page 2): a message sent while the
 * agent's question is open would replace it, so the composer asks once.
 * Send drops the question and sends the message; Cancel keeps the question
 * and gives the draft back.
 */
import { useRef, useState, type ReactNode } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

export function useSteerConfirm<T>({ waits, deliver, giveBack }: {
  /** A question waits now (read at send time). */
  waits: () => boolean
  deliver: (message: T) => void | Promise<void>
  /** Cancel: the draft goes back into the composer, the question stays. */
  giveBack: (message: T) => void
}): { submit: (message: T) => void | Promise<void>; dialog: ReactNode } {
  // The message waiting on the answer: the ref is what a close reads, the
  // flag is what opens the dialog.
  const heldRef = useRef<{ message: T } | null>(null)
  const [asking, setAsking] = useState(false)
  const take = () => {
    const held = heldRef.current
    heldRef.current = null
    setAsking(false)
    return held
  }
  const submit = (message: T) => {
    if (!waits()) return deliver(message)
    heldRef.current = { message }
    setAsking(true)
  }
  const dialog = (
    <ConfirmDialog
      open={asking}
      tone="default"
      onOpenChange={(open) => {
        if (open) return
        const held = take()
        if (held) giveBack(held.message)
      }}
      title="Replace the question?"
      description="The agent is waiting for your answer. Sending drops the question and sends your message instead."
      confirmLabel="Replace question"
      cancelLabel="Cancel"
      onConfirm={async () => {
        const held = take()
        if (held) await deliver(held.message)
      }}
    />
  )
  return { submit, dialog }
}
