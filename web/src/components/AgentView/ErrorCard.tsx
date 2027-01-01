import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { ErrorDetails } from '@/components/ui/error-details'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { PlainError } from './plain-error'

/** Settings → Model providers, at one provider when the error names it. */
export function openModelProviders(provider: string | null): void {
  useSettingsStore.getState().openSettings(provider === null ? 'models' : 'models-edit', provider)
}

/**
 * A failure in the transcript: the same words as the one that takes the
 * composer's place (``ComposerError``), the full text under Details. Only the
 * failure a finished turn ended with carries a way forward; the caller
 * decides which one that is.
 */
export function ErrorCard({ error, onRetry, onSwitchModel }: {
  error: PlainError
  /** Resend the latest prompt with the session's current model. */
  onRetry?: () => void
  /** Pick another model; it applies from the next message, so Retry after. */
  onSwitchModel?: () => void
}) {
  const { title, body, details, fix, provider } = error
  const hasWayForward = Boolean(onRetry || onSwitchModel)
  return (
    <div className="my-2">
      <Callout
        tone="error"
        role="alert"
        title={title}
        action={hasWayForward && (
          <div className="flex flex-wrap items-center gap-2">
            {onRetry && <Button size="xs" onClick={onRetry}>Retry</Button>}
            {onSwitchModel && <Button size="xs" onClick={onSwitchModel}>Switch model</Button>}
            {fix && <Button size="xs" onClick={() => openModelProviders(provider)}>{fix}</Button>}
          </div>
        )}
      >
        {(body || details) && (
          <>
            {body && <p className="break-words text-(--color-text)">{body}</p>}
            <ErrorDetails of="this run" error={details} copyable />
          </>
        )}
      </Callout>
    </div>
  )
}
