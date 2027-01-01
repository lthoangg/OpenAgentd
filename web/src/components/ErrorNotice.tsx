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
import type { RunStoppedError } from '@/components/composer/useComposerNeed'
import { openModelProviders } from '@/components/AgentView/ErrorCard'
import { useNowMs } from '@/hooks/use-now-ms'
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
      <div className="flex flex-col gap-2">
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

/** On a phone the main answer takes the width and the others share the row under it, as on an approval. */
const MAIN = 'phone:order-first phone:basis-full'
const SHARED = 'phone:flex-1'

/**
 * An error that stopped the run, in the composer's place: one plain sentence,
 * what to do, the full text under Details, then Retry and Switch model. ⌘↵
 * takes the main one. Reply in chat brings the composer back, and a new
 * message runs as usual. Errors of a single step stay in the step list.
 *
 * Retry leads unless it would meet the same answer: a rejected key is fixed
 * first (``fix``), and while the hosted model refuses, Switch model leads
 * until ``resetsAt`` (unix seconds) passes, counted down live.
 */
export function ComposerError({ error, onRetry, onSwitchModel, onReply }: {
  error: RunStoppedError
  onRetry?: () => void
  onSwitchModel?: () => void
  onReply: () => void
}) {
  const { title, body, details, fix, provider, switchFirst, resetsAt } = error
  const resetMs = resetsAt === null ? undefined : resetsAt * 1000
  const now = useNowMs(resetMs !== undefined, 1000, resetMs)
  const reset = resetMs !== undefined && now >= resetMs
  const openFix = fix === null ? undefined : () => openModelProviders(provider)
  const lead = openFix ? 'fix' : switchFirst && !reset && onSwitchModel ? 'switch' : 'retry'
  const when = resetMs === undefined ? null : reset ? 'You can retry now.' : `${formatResetIn(resetsAt, now)}.`
  return (
    <NeedFrame
      tone="error"
      label="The run stopped"
      title={title}
      onYes={{ fix: openFix, switch: onSwitchModel, retry: onRetry }[lead]}
      actions={(
        <>
          <Button type="button" variant="quiet" className={SHARED} onClick={onReply}>Reply in chat</Button>
          {lead !== 'retry' && onRetry && <Button type="button" variant="secondary" className={SHARED} onClick={onRetry}>Retry</Button>}
          {onSwitchModel && <Button type="button" variant={lead === 'switch' ? 'primary' : 'secondary'} className={lead === 'switch' ? MAIN : SHARED} onClick={onSwitchModel}>Switch model</Button>}
          {openFix && <Button type="button" variant="primary" className={MAIN} onClick={openFix}>{fix}</Button>}
          {lead === 'retry' && onRetry && <Button type="button" variant="primary" className={MAIN} onClick={onRetry}>Retry</Button>}
        </>
      )}
    >
      <p className="-mt-1 px-1 text-sm break-words text-(--color-text-muted)">
        {[body, when, 'Your work so far is kept.'].filter(Boolean).join(' ')}
      </p>
      <ErrorDetails of="this run" error={details} copyable className="px-1" />
    </NeedFrame>
  )
}
