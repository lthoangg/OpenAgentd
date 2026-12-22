/**
 * What a crash screen says: a title, a sentence, its actions and Copy
 * details for a bug report, with the error's raw message under Details
 * (DESIGN.md → Rulebook 10).
 * ``ComposerError`` is the other error notice: a stopped run, in the
 * composer's place.
 * The view boundary and the router's error page share it; the whole-app
 * screen (AppErrorBoundary) keeps its own copy so it imports almost nothing.
 */
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { NeedFrame } from '@/components/composer/NeedFrame'
import { useComposerNeed } from '@/components/composer/useComposerNeed'
import { CopyDetailsButton } from '@/components/AgentView/ErrorCard'
import { useNowMs } from '@/hooks/use-now-ms'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { formatResetIn } from '@/lib/usage/time-left'

export function errorOf(value: unknown): Error {
  return value instanceof Error ? value : new Error(typeof value === 'string' ? value : 'Unknown error')
}

/** What the copy button reads after a press; the error's message stays on screen either way. */
const COPY_LABEL = { idle: 'Copy details', copied: 'Copied', failed: "Couldn't copy" } as const

export function CopyErrorButton({ error }: { error: Error }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const onCopy = () => {
    // No clipboard, or it refused (a webview without focus or permission).
    const written = navigator.clipboard?.writeText(`${error.message}\n\n${error.stack ?? ''}`.trim()) ?? Promise.reject(new Error('no clipboard'))
    void written.then(() => setCopy('copied'), () => setCopy('failed'))
  }
  return (
    <Button variant="secondary" onClick={onCopy}>
      {COPY_LABEL[copy]}
    </Button>
  )
}

export function ErrorNotice({ title, description, error, actions, heading: Heading = 'h2' }: {
  title: string
  description: string
  error: Error
  actions: ReactNode
  heading?: 'h1' | 'h2'
}) {
  return (
    <div role="alert" className="flex max-w-sm flex-col items-center gap-4 px-6 text-center">
      <div className="flex flex-col gap-1.5">
        <Heading className="text-title font-semibold text-(--color-text)">{title}</Heading>
        <p className="text-sm text-(--color-text-muted)">{description}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {actions}
        <CopyErrorButton error={error} />
      </div>
      <ErrorDetails of="this view" error={error.message} className="flex flex-col items-center" />
    </div>
  )
}

/**
 * An error that stopped the run, in the composer's place (gallery page 2):
 * said plainly, the raw detail one line below, then Retry and Switch model
 * (and Copy details when `copyText` is given: a hosted refusal shows no raw
 * detail). ⌘↵ takes the main one. Reply in chat brings the composer
 * back, and a new message runs as usual. Errors of a single step stay in the
 * step list.
 *
 * `switchFirst`: retrying now meets the same answer (the hosted model
 * refused), so Switch model leads until `resetsAt` (unix seconds) passes,
 * counted down live; then Retry leads again.
 *
 * An authentication failure (`provider_auth_failed`) leads with Fix key
 * instead: retrying meets the same refusal with the same key. The stop
 * error in the store says which; the notice reads it there because the
 * slot that renders this notice passes only the run's own words.
 */
export function ComposerError({ message, detail, copyText = null, switchFirst = false, resetsAt = null, onRetry, onSwitchModel, onReply }: {
  message: string
  detail: string | null
  copyText?: string | null
  switchFirst?: boolean
  resetsAt?: number | null
  onRetry?: () => void
  onSwitchModel?: () => void
  onReply: () => void
}) {
  const resetMs = resetsAt === null ? undefined : resetsAt * 1000
  const now = useNowMs(resetMs !== undefined, 1000, resetMs)
  const reset = resetMs !== undefined && now >= resetMs
  const switchLeads = switchFirst && !reset && Boolean(onSwitchModel)
  // The stopped run's own code and provider: an authentication failure
  // cannot be retried into working, so Fix key leads and ⌘↵ follows it.
  const need = useComposerNeed()
  const authFailed = need?.kind === 'error' && need.code === 'provider_auth_failed'
  const authProvider = need?.kind === 'error' ? need.provider : null
  const fixKey = () => useSettingsStore.getState().openSettings(authProvider === null ? 'models' : 'models-edit', authProvider)
  const yes = authFailed ? fixKey : switchLeads ? onSwitchModel : onRetry
  // Provider errors already end with "...so far are kept." (streaming.rs KEPT).
  const kept = /\bkept\.?\s*$/.test(message) ? null : 'Your work so far is kept'
  const when = resetMs === undefined ? null : reset ? 'You can retry now' : formatResetIn(resetsAt, now)
  const hint = when ? [when, kept].filter(Boolean).join('. ') + '.' : kept ?? undefined
  return (
    <NeedFrame
      tone="error"
      caption="The run stopped"
      title={message}
      hint={hint}
      onYes={yes}
      actions={(
        <>
          <Button type="button" size="sm" variant="quiet" onClick={onReply}>Reply in chat</Button>
          {copyText && <CopyDetailsButton text={copyText} size="sm" />}
          {authFailed ? (
            <>
              {onRetry && <Button type="button" size="sm" variant="secondary" onClick={onRetry}>Retry</Button>}
              {onSwitchModel && <Button type="button" size="sm" variant="secondary" onClick={onSwitchModel}>Switch model</Button>}
              <Button type="button" size="sm" variant="primary" onClick={fixKey}>Fix key</Button>
            </>
          ) : switchLeads ? (
            <>
              {onRetry && <Button type="button" size="sm" variant="secondary" onClick={onRetry}>Retry</Button>}
              <Button type="button" size="sm" variant="primary" onClick={onSwitchModel}>Switch model</Button>
            </>
          ) : (
            <>
              {onSwitchModel && <Button type="button" size="sm" variant="secondary" onClick={onSwitchModel}>Switch model</Button>}
              {onRetry && <Button type="button" size="sm" variant="primary" onClick={onRetry}>Retry</Button>}
            </>
          )}
        </>
      )}
    >
      {detail && <p className="mx-0.5 rounded-control bg-(--bg-page) px-2.5 py-2 font-mono text-meta break-words text-(--color-text-muted)">{detail}</p>}
    </NeedFrame>
  )
}
