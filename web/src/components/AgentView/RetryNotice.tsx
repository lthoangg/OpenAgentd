import { formatDuration } from '@/utils/format'

/** Statuses a provider answers with when it has too much to do. */
const BUSY = new Set<unknown>([429, 503, 529])

/**
 * A provider call failed and is being asked again: one line that says what
 * happened and when the next try comes. From the second try on it counts
 * them, where there is a budget; a dropped connection is tried until the
 * network is back. When the tries run out, the error card after it says so.
 */
export function RetryNotice({ attempt, maxAttempts, delay, errorType, statusCode }: {
  attempt?: unknown
  maxAttempts?: unknown
  delay?: unknown
  errorType?: unknown
  statusCode?: unknown
}) {
  const budgeted = typeof maxAttempts === 'number'
  const happened = errorType === 'StreamCut'
    ? 'The reply was cut off.'
    : !budgeted
      ? 'The connection dropped.'
      : typeof statusCode === 'number' && !BUSY.has(statusCode)
        ? 'The provider answered with an error.'
        : 'The model is busy.'
  const wait = typeof delay === 'number' ? ` in ${formatDuration(Math.max(1, Math.ceil(delay)) * 1000, { whole: true })}` : ''
  const count = budgeted && typeof attempt === 'number' && attempt > 1 ? ` (${attempt} of ${maxAttempts})` : ''
  return (
    <p role="status" data-provider-retry="" className="text-xs text-(--color-text-muted)">
      {`${happened} Trying again${wait}${count}.`}
    </p>
  )
}
