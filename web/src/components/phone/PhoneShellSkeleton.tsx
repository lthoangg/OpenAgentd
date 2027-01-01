/**
 * The phone's one waiting screen, from launch until the app is up: the
 * chat's shape (a bar, the conversation's outline, the composer) rather than
 * a logo, so the native splash hands over to something that already looks
 * like the app (DESIGN.md → Rulebook 10). The startup screen, the "Switching
 * to …" screen and the router's loading fallback all draw this, so the steps
 * of a launch or a switch (and the reload between them) read as one screen.
 *
 * ``message`` is the one line of what is happening ("Switching to Mac…"),
 * under the bar; ``back`` puts Back where a phone's Back is.
 */
import type { ReactNode } from 'react'

import { TranscriptOutline } from '@/components/AgentView/TranscriptSkeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export function PhoneShellSkeleton({ label, message, back, className }: {
  /** What the screen is waiting for, for screen readers: "Loading OpenAgentd". */
  label: string
  message?: ReactNode
  /** Back, drawn in the bar's leading slot (it positions itself). */
  back?: ReactNode
  className?: string
}) {
  return (
    <div
      role="status"
      aria-label={label}
      aria-live="polite"
      aria-busy="true"
      data-phone-shell-skeleton=""
      className={cn('mobile-safe-shell mobile-viewport relative flex h-dvh flex-col bg-(--bg-page)', className)}
    >
      <header className="mobile-safe-header flex shrink-0 items-center gap-3 bg-(--bg-page) px-4">
        {/* Back places itself over the bar; the title bar keeps clear of it. */}
        {back ? <>{back}<span aria-hidden="true" className="w-14 shrink-0" /></> : <Skeleton aria-hidden="true" className="size-5 shrink-0 rounded-full" />}
        <Skeleton aria-hidden="true" className="h-3.5 w-36" />
      </header>
      {message && <div className="shrink-0 px-6 pt-2 text-center">{message}</div>}
      <div className="min-h-0 flex-1 overflow-hidden">
        <TranscriptOutline className="mx-auto max-w-reading px-3 py-6" />
      </div>
      <div aria-hidden="true" className="mx-auto w-full max-w-reading shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Skeleton className="h-12 w-full rounded-surface" />
      </div>
    </div>
  )
}
