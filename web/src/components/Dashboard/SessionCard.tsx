/**
 * One session on the Dashboard: its state mark, title and how long it has
 * been at it, and a second line with an agent's handle, what it does now and
 * how long that has run. Only a command is in the code font. One
 * that needs you shows its one action at rest: Review plan, Answer or
 * Approve. A click (or Enter) does that action, or opens the session when it
 * needs nothing (`cardAction`); Review plan and Changes open beside the
 * Dashboard, and the card whose canvas is open stays marked. Right-click (or
 * Shift+F10) offers Show output, Open, Stop and Changes as a menu. Space, or resting
 * keyboard focus on it for 300 ms, opens a peek under it: the now line in
 * full, the running call's last output lines and the same actions. Escape
 * closes the peek. A press sinks it to 98% (not under Reduce motion).
 *
 * `touch` (the phone): a tap does the same; a long press opens an action
 * sheet with Open, Changes and Stop. No
 * peek and no hover buttons.
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import { ContextMenu } from '@/components/ui/menu/context-menu'
import { MenuAction } from '@/components/ui/menu/menu-action'
import { useLiveNow } from '@/components/ToolCall/useElapsedClock'
import { useLongPress } from '@/hooks/use-long-press'
import { mediumHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { formatDuration } from '@/utils/format'
import { useUnreadStore } from '@/stores/useUnreadStore'
import { ASK_LABEL, cardAction, type DashboardActions } from './actions'
import { PRESS } from './BranchPill'
import { elapsed, isCommand, type DashboardSession } from './model'
import { STATE_LABEL, StatusRing } from './StatusRing'

export const PEEK_DELAY_MS = 300

export function SessionCard({
  session,
  git,
  elsewhere = null,
  peekOpen,
  onPeek,
  highlighted,
  dimmed,
  marked = false,
  onHover,
  actions,
  touch = false,
  className,
  style,
}: {
  session: DashboardSession
  /** Its checkout is a Git repository (Changes applies). */
  git: boolean
  /** The branch an agent works on, where no curve shows that it is not its lead's. */
  elsewhere?: string | null
  peekOpen: boolean
  onPeek: (id: string | null) => void
  highlighted?: boolean
  dimmed?: boolean
  /** Its canvas is open beside the Dashboard. */
  marked?: boolean
  onHover?: (id: string | null) => void
  actions: DashboardActions
  /** A phone: tap and long press instead of hover, peek and right-click. */
  touch?: boolean
  className?: string
  style?: CSSProperties
}) {
  const timer = useRef<number | undefined>(undefined)
  const cardRef = useRef<HTMLButtonElement>(null)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const hold = useLongPress(touch, () => {
    mediumHapticFeedback()
    setSheetOpen(true)
  })
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const schedule = (open: boolean, ms: number) => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => onPeek(open ? session.id : null), ms)
  }
  const needsYou = session.state === 'needs_input'
  const done = session.state === 'done'
  const unread = useUnreadStore((s) => done && s.ids.includes(session.id))
  const failed = useUnreadStore((s) => done && s.failed.includes(session.id))
  const stateLabel = failed ? 'Failed' : STATE_LABEL[session.state]
  const act = cardAction(session, actions)
  const canStop = session.state === 'working' || session.state === 'waiting'
  const nowLine = done ? stateLabel : session.now?.label ?? stateLabel
  // One clock for both times, so a command never reads longer than its turn.
  const now = useLiveNow(!done)
  const time = done ? '' : elapsed(session.since, now)
  const code = isCommand(session.now)
  // How long the command on the second line has run; the time above it is the whole turn's.
  const ran = !done && session.now?.since ? formatDuration(Math.max(0, now - session.now.since), { whole: true }) : null
  // Focus first: the peek closes when focus leaves the card.
  const showOutput = () => {
    cardRef.current?.focus()
    window.clearTimeout(timer.current)
    onPeek(session.id)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault()
      const box = cardRef.current?.getBoundingClientRect()
      setMenuAt({ x: box ? box.left + 24 : 0, y: box ? box.bottom : 0 })
      return
    }
    // Space opens the peek (the command's last output) instead of clicking.
    if (event.key === ' ' && event.target === cardRef.current) {
      event.preventDefault()
      window.clearTimeout(timer.current)
      onPeek(peekOpen ? null : session.id)
      return
    }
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
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') onHover?.(session.id) }}
      onPointerLeave={(event) => { hold.onPointerLeave(event); onHover?.(null) }}
      onPointerDown={hold.onPointerDown}
      onPointerMove={hold.onPointerMove}
      onPointerUp={hold.onPointerUp}
      onPointerCancel={hold.onPointerCancel}
      // Keyboard focus rests into the peek; a click's focus does not.
      onFocus={(event) => { if (!touch && event.target === (cardRef.current as EventTarget | null) && (event.target as Element).matches(':focus-visible')) schedule(true, PEEK_DELAY_MS) }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) schedule(false, 0) }}
      onKeyDown={touch ? undefined : onKeyDown}
      onContextMenu={touch ? hold.onContextMenu : (event) => {
        event.preventDefault()
        window.clearTimeout(timer.current)
        onPeek(null)
        setMenuAt({ x: event.clientX, y: event.clientY })
      }}
    >
      {/* The frame is the container; the button inside it draws no border (DESIGN.md → Fewer borders). */}
      <div
        data-dashboard-card-frame=""
        data-marked={marked || undefined}
        className={cn(
          'flex items-center rounded-xl border bg-(--bg-card) transition-[opacity,border-color,scale] duration-(--motion-instant) motion-safe:has-[[data-dashboard-card]:active]:scale-[0.98]',
          needsYou ? 'border-(--accent-orange-text)/60' : highlighted ? 'border-(--color-border-strong)' : 'border-(--color-border-subtle) hover:border-(--color-border)',
          marked && 'outline-2 outline-offset-1 outline-(--focus-ring)',
          dimmed && 'opacity-55',
          done && !unread && 'opacity-60',
        )}
      >
      <button
        ref={cardRef}
        type="button"
        data-dashboard-card=""
        data-state={session.state}
        aria-label={`${session.title}${session.handle ? `, ${session.handle}${elsewhere ? ` on ${elsewhere}` : ''}` : ''}. ${stateLabel}${session.now ? `: ${session.now.label}` : ''}`}
        aria-expanded={peekOpen}
        aria-haspopup={touch ? 'dialog' : undefined}
        onClick={act}
        onKeyUp={(event) => { if (event.key === ' ') event.preventDefault() }}
        className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-xl pr-2 pl-3 text-left phone:h-14 [-webkit-touch-callout:none]"
      >
        <StatusRing state={session.state} failed={failed} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-(--color-text)">{session.title}</span>
            {time && <span className="shrink-0 font-mono phone:font-sans text-meta tabular-nums text-(--color-text-muted)">{time}</span>}
          </span>
          <span className="flex min-w-0 items-baseline gap-2 text-meta text-(--color-text-muted)">
            {session.handle && <span className={cn(elsewhere ? 'max-w-[55%] truncate' : 'shrink-0')}>{elsewhere ? `${session.handle} on ${elsewhere}` : session.handle}</span>}
            <span data-dashboard-now="" className={cn('min-w-0 flex-1 truncate', code && 'font-mono phone:font-sans', needsYou && 'text-(--accent-orange-text)')}>{nowLine}</span>
            {ran && <span data-dashboard-ran="" className="shrink-0 font-mono phone:font-sans tabular-nums">{ran}</span>}
          </span>
        </span>
      </button>
      {/* Only what it needs from you; Open, Stop and Changes are in its menu and peek. */}
      {session.ask && (
        <Button size="xs" variant="primary" className={cn('mr-3', PRESS)} onClick={act} data-dashboard-ask={session.ask}>{ASK_LABEL[session.ask]}</Button>
      )}
      </div>
      {peekOpen && !done && (
        <div
          role="group"
          aria-label={`${session.title}: details`}
          data-dashboard-peek=""
          className="absolute left-6 top-full z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-(--color-border-subtle) bg-(--bg-card) p-3 shadow-(--shadow-depth)"
        >
          <div className="flex min-w-0 items-center gap-2">
            <StatusRing state={session.state} size="sm" />
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-(--color-text)">{session.title}</span>
            {session.handle && <span className="shrink-0 text-meta text-(--color-text-muted)">{session.handle}</span>}
          </div>
          <p className={cn('mt-1 whitespace-pre-wrap break-words pl-5 text-meta', code && 'font-mono phone:font-sans', needsYou ? 'text-(--color-text)' : 'text-(--color-text-muted)')}>{nowLine}</p>
          {session.now?.tail && (
            <pre data-dashboard-tail="" className="mt-2 max-h-20 overflow-hidden whitespace-pre-wrap break-all rounded-md bg-(--bg-key) px-2 py-2 font-mono text-meta text-(--color-text)">{session.now.tail}</pre>
          )}
          <div className="mt-3 flex items-center gap-2">
            <Button size="xs" variant={session.ask ? 'secondary' : 'primary'} onClick={() => actions.open(session.id)}>Open</Button>
            {canStop && <Button size="xs" variant="secondary" onClick={() => actions.stop(session)}>Stop</Button>}
            {git && <Button size="xs" variant="secondary" onClick={() => actions.showChanges(session.id)}>Changes</Button>}
            <span className="ml-auto text-meta text-(--color-text-muted)">esc close</span>
          </div>
        </div>
      )}
      {menuAt && (
        <ContextMenu at={menuAt} label={`Actions for ${session.title}`} onDismiss={() => setMenuAt(null)} className="min-w-36">
          {session.now?.tail && <MenuAction onDismiss={() => setMenuAt(null)} onSelect={showOutput}>Show output</MenuAction>}
          <MenuAction onDismiss={() => setMenuAt(null)} onSelect={() => actions.open(session.id)}>Open</MenuAction>
          {canStop && <MenuAction onDismiss={() => setMenuAt(null)} onSelect={() => actions.stop(session)}>Stop</MenuAction>}
          {git && <MenuAction onDismiss={() => setMenuAt(null)} onSelect={() => actions.showChanges(session.id)}>Changes</MenuAction>}
        </ContextMenu>
      )}
      {touch && (
        <ActionSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={session.title}
          items={[
            { id: 'open', label: 'Open', run: () => actions.open(session.id) },
            ...(git ? [{ id: 'changes', label: 'Changes', run: () => actions.showChanges(session.id) }] : []),
            ...(canStop ? [{ id: 'stop', label: 'Stop', danger: true, run: () => actions.stop(session) }] : []),
          ]}
        />
      )}
    </div>
  )
}
