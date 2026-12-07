import { MoreHorizontal } from 'lucide-react'
import { useRef } from 'react'
import { StatusChip } from '@/components/ui/chip'
import { IconButton } from '@/components/ui/icon-button'
import { StatusDot, reachabilityLabel, type Reachability } from '@/components/ui/status-dot'
import { ROW_PAD, TEXT } from '@/components/settings/tokens'
import { useLongPress } from '@/hooks/use-long-press'
import { mediumHapticFeedback } from '@/lib/haptics'
import { STATUS } from '@/lib/status'
import { cn } from '@/lib/utils'

export type Health = 'checking' | 'online' | 'offline'

/** A server's health in the app's one status vocabulary (lib/status). */
export function healthReachability(health: Health | undefined): Reachability {
  if (health === 'online') return 'connected'
  if (health === 'offline') return 'unreachable'
  return 'connecting'
}

/** A saved server's one status line: what its dot says (Connected, Connecting…, Can't reach). */
export function healthWord(health: Health | undefined): string {
  return reachabilityLabel(healthReachability(health))
}

export function ServerRow({
  health,
  title,
  subtitle,
  mono = false,
  note = null,
  origin,
  inUse,
  onMore,
  onOpen,
  children,
}: {
  /** `null`: no status dot (an account computer has no address to ping). */
  health: Health | null | undefined
  title: string
  subtitle?: string
  /** Title is a URL. */
  mono?: boolean
  /** Background connection state, under the subtitle. */
  note?: { text: string; tone: 'ok' | 'warn' | 'error' | 'muted' } | null
  /** Where the row comes from ("added by address"), after its status line. */
  origin?: string
  /** The app talks to this computer now. */
  inUse: boolean
  /** Touch: open the row's action sheet, from a long press or its ⋯. */
  onMore?: () => void
  /** Touch: a tap on the row's name opens it (Use, or Sessions when in use). */
  onOpen?: () => void
  children: React.ReactNode
}) {
  // The click that ends a long press must not also open the row.
  const heldRef = useRef(false)
  const longPress = useLongPress(Boolean(onMore), () => {
    heldRef.current = true
    mediumHapticFeedback()
    onMore?.()
  })
  return (
    <div
      data-server-row=""
      {...(onMore ? longPress : {})}
      className={cn(
        'flex min-h-(--phone-control) flex-col gap-2 sm:flex-row sm:items-center sm:gap-4 md:min-h-14',
        ROW_PAD,
        // The server's update (`ServerUpdateOnRow`) is part of this row: the
        // list's hairline, this row's bottom edge, goes under the update.
        'has-[+[data-server-update-on-row]]:border-b-0!',
        // Touch: one line, the button beside the name; no iOS callout on a hold.
        onMore && 'flex-row! items-center gap-3 [-webkit-touch-callout:none] select-none',
      )}
    >
      <div
        // The tap target is the row's full height: it takes over the row's
        // own vertical padding (``ROW_PAD``).
        className={cn('flex min-w-0 flex-1 items-center gap-3', onOpen && '-my-2.5 cursor-pointer self-stretch py-2.5 md:-my-3.5 md:py-3.5')}
        {...(onOpen ? {
          role: 'button',
          tabIndex: 0,
          'aria-label': `Open ${title}`,
          'data-server-open': '',
          onClick: () => {
            if (heldRef.current) { heldRef.current = false; return }
            onOpen()
          },
          onKeyDown: (event: React.KeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen() }
          },
        } : {})}
      >
        {health === null ? null : <StatusDot state={healthReachability(health)} className="shrink-0" />}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn('truncate', TEXT.label, mono && 'font-mono')}>{title}</span>
            {inUse ? <StatusChip status={STATUS.inUse} /> : null}
          </span>
          {subtitle ? (
            <span className={cn('mt-0.5 block truncate', TEXT.hint, subtitle.includes('://') && 'font-mono')}>
              {subtitle}{origin ? ` · ${origin}` : ''}
            </span>
          ) : null}
          {note ? (
            <span
              className={cn(
                'mt-0.5 block truncate',
                TEXT.hint,
                note.tone === 'ok' && 'text-(--accent-green-text)',
                note.tone === 'warn' && 'text-(--accent-orange-text)',
                note.tone === 'error' && 'text-(--color-error)',
              )}
            >
              {note.text}
              {origin ? <span className="text-(--color-text-muted)">{` · ${origin}`}</span> : null}
            </span>
          ) : null}
        </span>
      </div>
      <div className={cn('flex shrink-0 flex-wrap items-center gap-1.5', onMore ? 'pl-0' : 'pl-5 sm:pl-0')}>
        {children}
        {onMore ? (
          <IconButton label={`More actions for ${title}`} size="md" tip="none" onClick={onMore} className="text-(--color-text-muted)">
            <MoreHorizontal aria-hidden="true" />
          </IconButton>
        ) : null}
      </div>
    </div>
  )
}
