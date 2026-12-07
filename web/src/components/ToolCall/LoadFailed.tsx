/**
 * A part of a tool call that stayed on the server and did not load: what
 * failed, Retry, and the server's words behind Details.
 */
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'

export function LoadFailed({ what, error, onRetry }: {
  /** What did not load, as it reads after "Couldn't load": "the result". */
  what: string
  error: string
  onRetry: () => void
}) {
  return (
    <div role="status" className="bg-(--bg-input) px-3 py-2.5 text-xs text-(--color-text-muted)">
      <span>Couldn't load {what}.</span>{' '}
      <Button type="button" variant="link" size="sm" className="h-auto px-0!" onClick={onRetry}>Retry</Button>
      <ErrorDetails of={what} error={error} />
    </div>
  )
}
