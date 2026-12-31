/**
 * AppErrorBoundary — root render-crash guard.
 *
 * In the Tauri shells there is no address bar or refresh button: an uncaught
 * render error would leave the user staring at a dead webview until they
 * force-quit the app. This boundary catches the crash, shows the shared
 * Splash, and offers Reload, Copy details and the raw message under Details.
 *
 * Must stay dependency-light (no store/query imports) — anything it pulls in
 * is code that can no longer crash independently of the boundary itself.
 */

import { Component, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { Splash } from '@/components/ui/splash'
import { WindowCaptionButtons } from '@/components/WindowCaptionButtons'

// Its own copy of the labels: this file imports almost nothing (see above).
const COPY_LABEL = { idle: 'Copy details', copied: 'Copied', failed: "Couldn't copy" } as const

interface AppErrorBoundaryProps {
  children: ReactNode
  /** Injection point for tests; defaults to a full page reload. */
  reload?: () => void
}

interface AppErrorBoundaryState {
  error: Error | null
  copy: 'idle' | 'copied' | 'failed'
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null, copy: 'idle' }

  static getDerivedStateFromError(error: Error): Partial<AppErrorBoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error('AppErrorBoundary caught render error', error, info.componentStack)
  }

  private handleReload = () => {
    if (this.props.reload) {
      this.props.reload()
      return
    }
    window.location.reload()
  }

  private handleCopy = () => {
    const { error } = this.state
    if (!error) return
    const details = `${error.message}\n\n${error.stack ?? ''}`.trim()
    // No clipboard, or it refused (a webview without focus or permission).
    const written = navigator.clipboard?.writeText(details) ?? Promise.reject(new Error('no clipboard'))
    void written.then(() => this.setState({ copy: 'copied' }), () => this.setState({ copy: 'failed' }))
  }

  render() {
    const { error, copy } = this.state
    if (error === null) return this.props.children

    return (
      <>
        {/* The Windows app has no system frame, so a crash still needs Close. */}
        <WindowCaptionButtons />
        <Splash
          tone="alert"
          title="Something went wrong"
          message="The app hit an unexpected error and could not continue."
          actions={(
            <>
              <Button variant="primary" onClick={this.handleReload}>Reload</Button>
              <Button variant="secondary" onClick={this.handleCopy}>{COPY_LABEL[copy]}</Button>

      </>
        )}
      >
        {/* The raw message folds away, for a bug report (DESIGN.md → Rulebook 10). */}
        <ErrorDetails of="the app" error={error.message} className="flex flex-col items-center" />
      </Splash>
      </>
    )
  }
}
