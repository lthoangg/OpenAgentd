/**
 * What a crash screen says: a title, a sentence, the error's message in a
 * box that scrolls, its actions and Copy error details for a bug report.
 * ``ComposerError`` is the other error notice: a stopped run, in the
 * composer's place.
 * The view boundary and the router's error page share it; the whole-app
 * screen (AppErrorBoundary) keeps its own copy so it imports almost nothing.
 */
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { NeedFrame } from '@/components/composer/NeedFrame'

export function errorOf(value: unknown): Error {
  return value instanceof Error ? value : new Error(typeof value === 'string' ? value : 'Unknown error')
}

/** What the copy button reads after a press; the error's message stays on screen either way. */
const COPY_LABEL = { idle: 'Copy error details', copied: 'Copied', failed: "Couldn't copy" } as const

function CopyErrorButton({ error }: { error: Error }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const onCopy = () => {
    // No clipboard, or it refused (a webview without focus or permission).
    const written = navigator.clipboard?.writeText(`${error.message}\n\n${error.stack ?? ''}`.trim()) ?? Promise.reject(new Error('no clipboard'))
    void written.then(() => setCopy('copied'), () => setCopy('failed'))
  }
  return (
    <Button variant="quiet" onClick={onCopy}>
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
        <Heading className="text-base font-semibold text-(--color-text)">{title}</Heading>
        <p className="text-sm text-(--color-text-muted)">{description}</p>
        <p className="mt-1 max-h-24 scroll-y rounded-sm border border-(--color-border) bg-(--bg-card) px-3 py-2 text-left font-mono text-xs break-words text-(--color-text-2)">
          {error.message}
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {actions}
        <CopyErrorButton error={error} />
      </div>
    </div>
  )
}

/**
 * An error that stopped the run, in the composer's place (gallery page 2):
 * said plainly, the raw detail one line below, then today's Retry and
 * Switch model. ⌘↵ retries. Reply in chat brings the composer back, and a
 * new message runs as usual. Errors of a single step stay in the step list.
 */
export function ComposerError({ message, detail, onRetry, onSwitchModel, onReply }: {
  message: string
  detail: string | null
  onRetry?: () => void
  onSwitchModel?: () => void
  onReply: () => void
}) {
  return (
    <NeedFrame
      tone="error"
      caption="The run stopped"
      title={message}
      // Provider errors already end with "...so far are kept." (streaming.rs KEPT).
      hint={/\bkept\.?\s*$/.test(message) ? undefined : 'Your work so far is kept'}
      onYes={onRetry}
      actions={(
        <>
          <Button type="button" size="sm" variant="quiet" onClick={onReply}>Reply in chat</Button>
          {onSwitchModel && <Button type="button" size="sm" variant="secondary" onClick={onSwitchModel}>Switch model</Button>}
          {onRetry && <Button type="button" size="sm" variant="primary" onClick={onRetry}>Retry</Button>}
        </>
      )}
    >
      {detail && <p className="mx-0.5 rounded-sm bg-(--bg-page) px-2.5 py-2 font-mono text-meta break-words text-(--color-text-muted)">{detail}</p>}
    </NeedFrame>
  )
}
