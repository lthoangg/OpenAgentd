/**
 * ViewErrorBoundary — a crash in the chat column or the Review panel shows a
 * recovery panel in their place, so the header, the sidebar and the status
 * bar keep working: open another session, Settings, or try the view again.
 * Another session (``resetKey``) renders the view afresh, as Try again does.
 *
 * An overlay (Settings, Usage, Shortcuts, the palette) passes ``onClose``:
 * its error is a card over the running app with a way out (Close, Escape)
 * beside Retry, and reopening the overlay tries again. ``QuietErrorBoundary``
 * is the other half: a background part (a keymap sync, a theme watcher) that
 * fails renders nothing and leaves the app alone.
 */
import { Component, useEffect, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ErrorNotice } from '@/components/ErrorNotice'

interface ViewErrorBoundaryProps {
  children: ReactNode
  /** The view's identity (the session): a new one clears the error. */
  resetKey?: unknown
  /** Overlay errors: what failed ("Couldn't show Settings") and how it reassures. */
  title?: string
  description?: string
  /** Set for an overlay: Close (and Escape) leaves it; Retry tries again. */
  onClose?: () => void
  /** Told when an error is caught, for a caller that gates its own subtree. */
  onCaught?: (error: Error) => void
}

interface ViewErrorBoundaryState {
  error: Error | null
  resetKey: unknown
}

export class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  state: ViewErrorBoundaryState = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<ViewErrorBoundaryState> {
    return { error }
  }

  static getDerivedStateFromProps(props: ViewErrorBoundaryProps, state: ViewErrorBoundaryState): Partial<ViewErrorBoundaryState> | null {
    return Object.is(props.resetKey, state.resetKey) ? null : { error: null, resetKey: props.resetKey }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('ViewErrorBoundary caught render error', error, info.componentStack)
    this.props.onCaught?.(error)
  }

  render() {
    const { error } = this.state
    if (error === null) return this.props.children
    const { title, description, onClose } = this.props
    if (onClose) {
      return (
        <OverlayError
          title={title ?? DEFAULT_TITLE}
          description={description ?? ''}
          error={error}
          onClose={onClose}
          onRetry={() => this.setState({ error: null })}
        />
      )
    }
    return (
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center bg-(--bg-page)">
        <ErrorNotice
          title={DEFAULT_TITLE}
          description="Something in it failed to render. Try again, or open another session."
          error={error}
          actions={<Button onClick={() => this.setState({ error: null })}>Retry</Button>}
        />
      </div>
    )
  }
}

const DEFAULT_TITLE = "Couldn't show this view"

/** An overlay's error: a card over the running app (``.oa-overlay-error`` —
 * only the card takes pointer events), Escape or Close leaves it, Retry
 * renders it afresh. */
function OverlayError({ title, description, error, onClose, onRetry }: {
  title: string
  description: string
  error: Error
  onClose: () => void
  onRetry: () => void
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="oa-overlay-error">
      <ErrorNotice
        title={title}
        description={description}
        error={error}
        actions={(
          <>
            <Button onClick={onClose}>Close</Button>
            <Button variant="primary" onClick={onRetry}>Retry</Button>
          </>
        )}
      />
    </div>
  )
}

/**
 * A background part (a sync, a watcher, a notice) that fails to load or
 * render shows nothing: the app it supports keeps running, and the error is
 * in the console for a report.
 */
export class QuietErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error) {
    console.error('A background part failed', error)
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}
