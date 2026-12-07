/**
 * An .html file tab's Rendered view: the file served by the workspace's
 * local preview listener (`openPreview`, kind `file`) and framed with its
 * scripts running, as the Browser tab frames it. Never a public address:
 * the frame loads the listener's loopback origin (or the native relay's).
 *
 * The listener is shared by every file of the workspace and closes on its
 * own when idle, so this view does not close it.
 */
import { useEffect, useState } from 'react'
import { openPreview } from '@/api/preview'
import { Button } from '@/components/ui/button'

type FrameState = { kind: 'loading' } | { kind: 'ready'; src: string } | { kind: 'failed'; message: string }

export function HtmlFileFrame({ workspace, path }: { workspace: string; path: string }) {
  const [state, setState] = useState<FrameState>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    setState({ kind: 'loading' })
    openPreview(workspace, { kind: 'file', path })
      .then((info) => {
        if (!cancelled) setState({ kind: 'ready', src: info.url })
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ kind: 'failed', message: error instanceof Error ? error.message : String(error) })
      })
    return () => {
      cancelled = true
    }
  }, [workspace, path, attempt])

  if (state.kind === 'failed') {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-(--color-text-muted)">
        <p>Couldn&apos;t show this page. {state.message}</p>
        <Button type="button" size="xs" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
          Retry
        </Button>
      </div>
    )
  }
  if (state.kind === 'loading') return <div aria-busy="true" className="h-full bg-(--bg-page)" />
  return (
    <iframe
      title={`Rendered ${path}`}
      src={state.src}
      // The Browser tab's sandbox: the page's own origin, no top navigation.
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
      className="block h-full w-full border-0 bg-white"
    />
  )
}
