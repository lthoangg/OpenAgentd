/**
 * One session on the Dashboard: its state mark, title, an agent's handle,
 * how long it has been at it, and a second line with what it does now. A
 * click (or Enter) opens it. Resting on it (or focusing it) for 300 ms
 * opens a peek under it: the now line in full, the running call's last
 * output lines, and Open, Stop and Changes, or Answer when it needs you.
 * Escape closes the peek.
 */
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { DashboardActions } from './actions'
import { elapsed, type DashboardSession } from './model'
import { STATE_LABEL, StatusRing } from './StatusRing'

export const PEEK_DELAY_MS = 300
const PEEK_LEAVE_MS = 150

export function SessionCard({
  session,
  now,
  git,
  leadTitle = null,
  peekOpen,
  onPeek,
  highlighted,
  dimmed,
  onHover,
  actions,
  className,
  style,
}: {
  session: DashboardSession
  now: number
  /** Its checkout is a Git repository (Changes applies). */
  git: boolean
  /** The lead of an agent whose lead is listed on another branch. */
  leadTitle?: string | null
  peekOpen: boolean
  onPeek: (id: string | null) => void
  highlighted?: boolean
  dimmed?: boolean
  onHover?: (id: string | null) => void
  actions: DashboardActions
  className?: string
  style?: CSSProperties
}) {
  const timer = useRef<number | undefined>(undefined)
  const cardRef = useRef<HTMLButtonElement>(null)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const schedule = (open: boolean, ms: number) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => onPeek(open ? session.id : null), ms)
  }
  const needsYou = session.state === 'needs_input'
  const done = session.state === 'done'
  const nowLine = done ? 'Done' : session.now?.label ?? STATE_LABEL[session.state]
  const time = done ? '' : elapsed(session.since, now)
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && peekOpen) {
      event.stopPropagation()
      window.clearTimeout(timer.current)
      onPeek(null)
      cardRef.current?.focus()
    }
  }
  return (
    <div
      data-dashboard-session={session.id}
      className={cn(className ?? 'relative')}
      style={style}
      onPointerEnter={() => { onHover?.(session.id); schedule(true, PEEK_DELAY_MS) }}
      onPointerLeave={() => { onHover?.(null); schedule(false, PEEK_LEAVE_MS) }}
      onFocus={() => schedule(true, PEEK_DELAY_MS)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) schedule(false, 0) }}
      onKeyDown={onKeyDown}
    >
      {/* The frame is the container; the button inside it draws no border (DESIGN.md → Fewer borders). */}
      <div
        data-dashboard-card-frame=""
        className={cn(
          'rounded-xl border bg-(--bg-card) transition-[opacity,border-color] duration-(--motion-fast)',
          needsYou ? 'border-(--accent-orange-text)/60' : highlighted ? 'border-(--color-border-strong)' : 'border-(--color-border-subtle) hover:border-(--color-border)',
          dimmed && 'opacity-55',
          done && 'opacity-60',
        )}
      >
      <button
        ref={cardRef}
        type="button"
        data-dashboard-card=""
        data-state={session.state}
        aria-label={`${session.title}${session.handle ? `, ${session.handle}${leadTitle ? ` of ${leadTitle}` : ''}` : ''}. ${STATE_LABEL[session.state]}${session.now ? `: ${session.now.label}` : ''}`}
        aria-expanded={peekOpen}
        onClick={() => actions.open(session.id)}
        className="flex h-12 w-full min-w-0 items-center gap-2.5 rounded-xl pl-2.5 pr-3 text-left"
      >
        <StatusRing state={session.state} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 flex-1 truncate text-xs text-(--color-text)">{session.title}</span>
            {session.handle && <span className={cn('font-mono text-meta text-(--color-text-subtle)', leadTitle ? 'max-w-[45%] truncate' : 'shrink-0')}>{leadTitle ? `${session.handle} of ${leadTitle}` : session.handle}</span>}
            {time && <span className="shrink-0 font-mono text-meta tabular-nums text-(--color-text-muted)">{time}</span>}
          </span>
          <span className={cn('min-w-0 truncate font-mono text-meta', needsYou ? 'text-(--accent-orange-text)' : 'text-(--color-text-muted)')}>{nowLine}</span>
        </span>
      </button>
      </div>
      {peekOpen && !done && (
        <div
          role="group"
          aria-label={`${session.title}: details`}
          data-dashboard-peek=""
          className="absolute left-6 top-full z-30 mt-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-(--color-border-subtle) bg-(--bg-card) p-3 shadow-(--shadow-depth)"
        >
          <div className="flex min-w-0 items-center gap-2">
            <StatusRing state={session.state} size="sm" />
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-(--color-text)">{session.title}</span>
            {session.handle && <span className="shrink-0 font-mono text-meta text-(--color-text-subtle)">{session.handle}</span>}
          </div>
          <p className={cn('mt-1 whitespace-pre-wrap break-words pl-5 font-mono text-meta', needsYou ? 'text-(--color-text)' : 'text-(--color-text-muted)')}>{nowLine}</p>
          {session.now?.tail && (
            <pre data-dashboard-tail="" className="mt-2 max-h-20 overflow-hidden whitespace-pre-wrap break-all rounded-md bg-(--bg-key) px-2 py-1.5 font-mono text-meta text-(--color-text-2)">{session.now.tail}</pre>
          )}
          <div className="mt-2.5 flex items-center gap-1.5">
            <Button size="xs" variant="primary" onClick={() => actions.open(session.id)}>{needsYou ? 'Answer' : 'Open'}</Button>
            {session.state === 'working' && <Button size="xs" variant="secondary" onClick={() => actions.stop(session)}>Stop</Button>}
            {git && <Button size="xs" variant="secondary" onClick={() => actions.showChanges(session.id)}>Changes</Button>}
            <span className="ml-auto text-meta text-(--color-text-subtle)">↵ open · esc close</span>
          </div>
        </div>
      )}
    </div>
  )
}
