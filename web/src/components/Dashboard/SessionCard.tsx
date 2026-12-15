/**
 * One session on the Dashboard: its state mark, title, an agent's handle,
 * how long it has been at it, and a second line with what it does now. One
 * that needs you shows its one action at rest: Review plan, Answer or
 * Approve. A click (or Enter) does that action, or shows its Changes when it
 * needs nothing (`cardAction`); Review plan and Changes open beside the
 * Dashboard, and the card whose canvas is open stays marked. Hover or focus
 * shows Open, Stop and Changes inline; right-click (or Shift+F10) offers the
 * same as a menu. Space, or resting keyboard focus on it for 300 ms, opens a
 * peek under it: the now line in full and the running call's last output
 * lines. Escape closes the peek. A press sinks it to 98% (not under Reduce
 * motion).
 *
 * `touch` (the phone): a tap does what it needs from you, else opens the
 * chat; a long press opens an action sheet with Open, Changes and Stop. No
 * peek and no hover buttons.
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import { ContextMenu } from '@/components/ui/menu/context-menu'
import { MenuAction } from '@/components/ui/menu/menu-action'
import { useLongPress } from '@/hooks/use-long-press'
import { mediumHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { ASK_LABEL, cardAction, type DashboardActions } from './actions'
import { PRESS } from './BranchPill'
import { elapsed, type DashboardSession } from './model'
import { STATE_LABEL, StatusRing } from './StatusRing'

export const PEEK_DELAY_MS = 300

export function SessionCard({
  session,
  now,
  git,
  leadTitle = null,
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
  now: number
  /** Its checkout is a Git repository (Changes applies). */
  git: boolean
  /** The lead of an agent whose lead is listed on another branch. */
  leadTitle?: string | null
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
  const act = cardAction(session, git, actions)
  // A phone keeps Changes for the sheet: a tap that needs nothing opens the chat.
  const tap = touch && !session.ask ? () => actions.open(session.id) : act
  const canStop = session.state === 'working' || session.state === 'waiting'
  const nowLine = done ? 'Done' : session.now?.label ?? STATE_LABEL[session.state]
  const time = done ? '' : elapsed(session.since, now)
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
          'group/card flex items-center rounded-xl border bg-(--bg-card) transition-[opacity,border-color,scale] duration-(--motion-instant) motion-safe:has-[[data-dashboard-card]:active]:scale-[0.98]',
          needsYou ? 'border-(--accent-orange-text)/60' : highlighted ? 'border-(--color-border-strong)' : 'border-(--color-border-subtle) hover:border-(--color-border)',
          marked && 'outline-2 outline-offset-1 outline-(--focus-ring)',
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
        aria-haspopup={touch ? 'dialog' : undefined}
        onClick={tap}
        onKeyUp={(event) => { if (event.key === ' ') event.preventDefault() }}
        className="flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl pr-2 pl-2.5 text-left phone:h-14 [-webkit-touch-callout:none]"
      >
        <StatusRing state={session.state} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 flex-1 truncate text-xs text-(--color-text)">{session.title}</span>
            {session.handle && <span className={cn('font-mono text-meta text-(--color-text-subtle)', leadTitle ? 'max-w-[45%] truncate' : 'shrink-0')}>{leadTitle ? `${session.handle} of ${leadTitle}` : session.handle}</span>}
            {time && <span className="shrink-0 font-mono text-meta tabular-nums text-(--color-text-muted) group-hover/card:hidden group-has-[:focus-visible]/card:hidden">{time}</span>}
          </span>
          <span className={cn('min-w-0 truncate font-mono text-meta', needsYou ? 'text-(--accent-orange-text)' : 'text-(--color-text-muted)')}>{nowLine}</span>
        </span>
      </button>
      {/* At rest only what it needs from you; on hover or focus, Open / Stop / Changes too. */}
      {!done && !touch && (
        <span data-dashboard-quick="" className="mr-2 hidden shrink-0 items-center gap-1 group-hover/card:flex group-has-[:focus-visible]/card:flex">
          <Button size="xs" variant="quiet" className={PRESS} onClick={() => actions.open(session.id)}>Open</Button>
          {canStop && <Button size="xs" variant="quiet" className={PRESS} onClick={() => actions.stop(session)}>Stop</Button>}
          {git && <Button size="xs" variant="quiet" className={PRESS} onClick={() => actions.showChanges(session.id)}>Changes</Button>}
        </span>
      )}
      {session.ask && (
        <Button size="xs" variant="primary" className={cn('mr-2.5', PRESS)} onClick={act} data-dashboard-ask={session.ask}>{ASK_LABEL[session.ask]}</Button>
      )}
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
            <Button size="xs" variant={session.ask ? 'secondary' : 'primary'} onClick={() => actions.open(session.id)}>Open</Button>
            {canStop && <Button size="xs" variant="secondary" onClick={() => actions.stop(session)}>Stop</Button>}
            {git && <Button size="xs" variant="secondary" onClick={() => actions.showChanges(session.id)}>Changes</Button>}
            <span className="ml-auto text-meta text-(--color-text-subtle)">esc close</span>
          </div>
        </div>
      )}
      {menuAt && (
        <ContextMenu at={menuAt} label={`Actions for ${session.title}`} onDismiss={() => setMenuAt(null)} className="min-w-36">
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
