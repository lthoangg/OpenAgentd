/**
 * Splash — the whole-window screen with the logo: starting up, loading a
 * route, switching computers, a crash, a page that does not exist. One
 * layout for all of them (design/redesign.md → Stage parts): the mark, one
 * live region holding the title and the status line, then the actions and
 * anything else outside it, so a screen reader hears the words once and
 * never the buttons. The phone's loading screens use PhoneShellSkeleton
 * instead (`LoadingSplash`).
 *
 * `tone="status"` (waiting) announces politely under `label`; `tone="alert"`
 * (a crash, a failure) is an alert. Imports nothing but the logo, so the
 * app's crash boundary can draw it.
 */
import type { ReactNode } from 'react'

import { Mark } from '@/components/brand/Logo'
import { cn } from '@/lib/utils'

export interface SplashProps {
  /** What the screen waits for, for screen readers: "Loading OpenAgentd". Status screens only. */
  label?: string
  tone?: 'status' | 'alert'
  /** The mark's running line pulses while something is under way. */
  pulse?: boolean
  title?: ReactNode
  /** The one status line: words, or a node that draws its own. */
  message?: ReactNode
  /** Buttons, outside the live region. */
  actions?: ReactNode
  /** Anything under the actions (a link, error details). */
  children?: ReactNode
  className?: string
}

export function Splash({ label, tone = 'status', pulse = false, title, message, actions, children, className }: SplashProps) {
  const status = tone === 'status'
  return (
    <div data-splash="" className={cn('mobile-safe-shell mobile-viewport flex h-dvh items-center justify-center bg-(--bg-page)', className)}>
      <div className="flex max-w-sm flex-col items-center gap-5 px-6 text-center">
        <Mark size={88} pulse={pulse} title="OpenAgentd" className="text-(--color-text)" />
        <div
          role={tone}
          aria-label={status ? label : undefined}
          aria-live={status ? 'polite' : undefined}
          className="flex flex-col items-center gap-1.5"
        >
          {title && <h1 className="text-title font-semibold text-(--color-text)">{title}</h1>}
          {typeof message === 'string' ? <p className="text-sm text-(--color-text-muted)">{message}</p> : message}
        </div>
        {actions && <div className="flex flex-wrap justify-center gap-2">{actions}</div>}
        {children}
      </div>
    </div>
  )
}
