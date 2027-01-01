/**
 * The line under the message box when a message did not go out: why, in one
 * sentence. The text is back in the box by then, and the next send clears
 * the line (``failure-state.ts``, the ``send`` slot), so it takes no toast.
 */
import { ErrorDetails } from '@/components/ui/error-details'
import { failureSentence } from '@/lib/failure-toast'
import { useAgentStore } from '@/stores/useAgentStore'
import { isTransientNetworkError } from '@/utils/errors'

export function SendFailure() {
  const slot = useAgentStore((s) => s.failureSlots.send)
  if (slot.kind !== 'failed') return null
  const raw = typeof slot.error === 'string' ? slot.error : slot.error.message
  const offline = isTransientNetworkError(new Error(raw))
  const why = offline ? "Can't reach the server." : failureSentence(raw)
  return (
    <div data-send-failure="" className="px-3 pt-1 text-xs text-(--color-error)">
      <p role="alert">{`Not sent. ${why ?? 'Try again.'}`}</p>
      {!why && <ErrorDetails of="the send" error={raw} copyable />}
    </div>
  )
}
