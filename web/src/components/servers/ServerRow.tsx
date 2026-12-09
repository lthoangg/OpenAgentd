/**
 * ServerRow — one computer in the list of computers (`AppBackendPanel`, the
 * account's rows, Settings → Account devices).
 *
 * A tile with the kind's glyph (this computer, one added by address, one of
 * the account), the name, and one status line that starts with a coloured
 * dot and its word ("Connected", "Stopped", "Can't reach"). On the right the
 * row's one action (Use, Start and use, Chats ›, Details), then ⋯ with the
 * rest: an action sheet on touch (also on a long press), a menu at the
 * button elsewhere. The computer in use sits alone in the list's
 * "Connected to" card and draws its tile filled (`current`).
 */
import { Cloud, Laptop, MoreHorizontal, Server, type LucideIcon } from 'lucide-react'
import { Fragment, useRef, useState } from 'react'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { ContextMenu, ContextMenuSeparator } from '@/components/ui/menu/context-menu'
import { IconButton } from '@/components/ui/icon-button'
import { MenuAction } from '@/components/ui/menu/menu-action'
import { StatusDot, reachabilityLabel, type Reachability } from '@/components/ui/status-dot'
import { ROW_PAD, TEXT } from '@/components/ui/panel-tokens'
import { useLongPress } from '@/hooks/use-long-press'
import { useTouchFirst } from '@/hooks/use-touch-first'
import { mediumHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'

export type Health = 'checking' | 'online' | 'offline'

/** What a row is: this computer, one added by address, or one of the account. */
export type ComputerKind = 'this' | 'address' | 'account'

const KIND_ICON: Record<ComputerKind, LucideIcon> = {
  this: Laptop,
  address: Server,
  account: Cloud,
}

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
  kind = 'address',
  health,
  title,
  subtitle,
  mono = false,
  note = null,
  origin,
  inUse,
  current = false,
  more,
  onOpen,
  children,
}: {
  kind?: ComputerKind
  /**
   * The dot: whether it answers, ``stopped`` (this computer, not running:
   * a still, quiet dot), or ``null`` for none (an account computer the
   * account could not say about).
   */
  health: Health | 'stopped' | null | undefined
  title: string
  subtitle?: string
  /** Title is a URL. */
  mono?: boolean
  /** Background connection state, in place of the subtitle. */
  note?: { text: string; tone: 'ok' | 'warn' | 'error' | 'muted' } | null
  /** Where the row comes from ("added by address"), after its status line. */
  origin?: string
  /** The app talks to this computer now. */
  inUse: boolean
  /** Drawn in the "Connected to" card: the tile is filled. */
  current?: boolean
  /** ⋯: the row's other actions. A sheet on touch (and a long press), a menu elsewhere. */
  more?: ActionSheetItem[]
  /** Touch: a tap on the row's name opens it (Use, or its chats when in use). */
  onOpen?: () => void
  children?: React.ReactNode
}) {
  const touch = useTouchFirst()
  const hasMore = Boolean(more && more.length > 0)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  // The click that ends a long press must not also open the row.
  const heldRef = useRef(false)
  const longPress = useLongPress(touch && hasMore, () => {
    heldRef.current = true
    mediumHapticFeedback()
    setSheetOpen(true)
  })
  const Icon = KIND_ICON[kind]
  const openMore = (button: HTMLElement) => {
    if (touch) {
      setSheetOpen(true)
      return
    }
    const rect = button.getBoundingClientRect()
    setMenuAt({ x: rect.right, y: rect.bottom + 4 })
  }
  const line = note ? note.text : subtitle
  return (
    <div
      data-server-row=""
      data-in-use={inUse ? '' : undefined}
      {...(touch && hasMore ? longPress : {})}
      className={cn(
        'flex min-h-(--phone-control) items-center gap-3 md:min-h-14',
        ROW_PAD,
        // The server's update (`ServerUpdateOnRow`) is part of this row: the
        // list's hairline, this row's bottom edge, goes under the update.
        'has-[+[data-server-update-on-row]]:border-b-0!',
        // Touch: no iOS callout on a hold.
        touch && hasMore && '[-webkit-touch-callout:none] select-none',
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
        <span
          aria-hidden="true"
          data-computer-kind={kind}
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-control',
            current ? 'bg-(--color-fill-selected) text-(--color-text)' : 'bg-(--bg-key) text-(--color-text-2)',
          )}
        >
          <Icon size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate', TEXT.label, mono && 'font-mono')}>{title}</span>
          {line ? (
            <span className={cn('mt-0.5 flex min-w-0 items-center gap-1.5', TEXT.hint)}>
              {health === null ? null : health === 'stopped' ? (
                <span aria-hidden="true" data-status-dot="stopped" className="size-1.5 shrink-0 rounded-full bg-(--color-text-subtle)" />
              ) : (
                <StatusDot state={healthReachability(health)} className="shrink-0" />
              )}
              <span
                className={cn(
                  'min-w-0 truncate',
                  !note && subtitle?.includes('://') && 'font-mono',
                  note?.tone === 'ok' && 'text-(--accent-green-text)',
                  note?.tone === 'warn' && 'text-(--accent-orange-text)',
                  note?.tone === 'error' && 'text-(--color-error)',
                )}
              >
                {line}
                {origin && !note ? ` · ${origin}` : null}
              </span>
            </span>
          ) : null}
        </span>
      </div>
      {children || hasMore ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {children}
          {hasMore ? (
            <IconButton
              label={`More actions for ${title}`}
              size="md"
              tip="none"
              onClick={(event) => openMore(event.currentTarget)}
              className="text-(--color-text-muted)"
            >
              <MoreHorizontal aria-hidden="true" />
            </IconButton>
          ) : null}
        </div>
      ) : null}
      {hasMore && touch ? (
        <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={title} items={more ?? []} />
      ) : null}
      {hasMore && menuAt ? (
        <ContextMenu at={menuAt} label={`Actions for ${title}`} onDismiss={() => setMenuAt(null)} className="min-w-44">
          {(more ?? []).map((item) => (
            <Fragment key={item.id}>
              {item.separatorBefore ? <ContextMenuSeparator /> : null}
              <MenuAction onDismiss={() => setMenuAt(null)} onSelect={item.run} danger={item.danger} disabled={item.disabled}>
                {item.label}
              </MenuAction>
            </Fragment>
          ))}
        </ContextMenu>
      ) : null}
    </div>
  )
}
