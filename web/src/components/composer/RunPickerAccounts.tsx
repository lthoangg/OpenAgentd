/**
 * The run picker's accounts: the account in use, with its quota, and the
 * provider's other accounts to pick from. No Auto row: every session moves
 * on when its account hits a limit. The check is the session's choice (its
 * lock, or the account in use without one); "in use" marks the account it
 * moved to when that differs.
 *
 * Two shapes:
 * - ``menu`` (desktop): one row in the band names the account in use and
 *   opens the list as a menu beside the picker, so the picker never grows
 *   and the models never move under the pointer. It opens on the side with
 *   room (left of a picker near the right edge). A pick closes it, keeping
 *   the picker open; Escape closes only it, handing the keys back to its
 *   row; a press elsewhere closes it too.
 * - ``group`` (phone sheet): the list itself, headed "Account", under the
 *   models: nothing to open.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronRight } from 'lucide-react'

import type { StoredCredential } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Chip, StatusChip } from '@/components/ui/chip'
import { MENU_GROUP_HEADING_CLASS, MENU_ITEM_CLASS, MENU_PANEL_CLASS } from '@/components/ui/menu/menu-styles'
import { useKeyLayer } from '@/lib/keyboard/hooks'
import { quotaSegments } from '@/lib/run-settings'
import { STATUS } from '@/lib/status'
import { cn } from '@/lib/utils'
import { useProviderUsageQuery } from '@/queries/useProvidersQuery'

/** The band's label column: "Account". */
export const FOOTER_LABEL_CLASS = 'w-16 shrink-0 text-meta text-(--color-text-muted)'

/** The menu's width, and the room it needs beside the picker to open on the left. */
const MENU_WIDTH_PX = 288

export interface AccountRowProps {
  providerId: string
  providerLabel: string
  accounts: StoredCredential[]
  usage: boolean
  /** The account the session is locked to (starts on); `null` follows the provider's choice. */
  locked: StoredCredential | null
  /** The account the session runs on now. */
  inUse: StoredCredential | null
  onPick: (id: string) => void
  /** Enter on an account: pick it and close, as Enter on a level does. */
  onPickAndClose: (id: string) => void
  /** Sign a signed-out account back in (Settings → Model providers). */
  onReconnect: () => void
  /** ``group`` in the phone sheet, ``menu`` on a desktop. */
  shape: 'menu' | 'group'
}

export function AccountRow(props: AccountRowProps) {
  const { accounts, locked, inUse, shape } = props
  const signedOut = accounts.some((account) => account.status === 'needs_reconnect')
  const checked = locked?.id ?? inUse?.id ?? null
  const shown = accounts.find((account) => account.id === checked) ?? inUse ?? null
  if (shape === 'group') {
    return (
      <div data-account-list="" className="flex min-w-0 flex-col">
        <div aria-hidden="true" className={cn(MENU_GROUP_HEADING_CLASS, 'flex gap-2')}>
          <span>Account</span>
          <span className="ml-auto">moves on at a limit</span>
        </div>
        <AccountList {...props} />
      </div>
    )
  }
  return <AccountMenu {...props} shown={shown} openFirst={signedOut} />
}

function AccountMenu(props: AccountRowProps & { shown: StoredCredential | null; openFirst: boolean }) {
  const { providerId, usage, shown, openFirst } = props
  // Open from the start when one needs the user (signed out).
  const [open, setOpen] = useState(openFirst)
  const [side, setSide] = useState<'left' | 'right'>('left')
  const rowRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const close = (refocus: boolean) => {
    setOpen(false)
    if (refocus) rowRef.current?.focus({ preventScroll: true })
  }
  // Escape closes the menu, not the picker around it.
  useKeyLayer(open, { kind: 'transient', onClose: () => close(true), element: () => menuRef.current })
  useEffect(() => {
    if (!open) return
    // The side with room: the picker usually opens at the right edge, from the composer's chip.
    const picker = rowRef.current?.closest('[data-run-picker]')?.getBoundingClientRect()
    setSide(picker && picker.left < MENU_WIDTH_PX + 16 ? 'right' : 'left')
    const onPress = (event: PointerEvent) => {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || rowRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPress, true)
    return () => document.removeEventListener('pointerdown', onPress, true)
  }, [open])
  const toggle = () => {
    if (open) return close(false)
    setOpen(true)
    // The keys go to the checked account, so ↑↓/Tab and Enter work at once.
    requestAnimationFrame(() => {
      const radios = menuRef.current?.querySelectorAll<HTMLElement>('[role="radio"]')
      const target = menuRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? radios?.[0]
      target?.focus({ preventScroll: true })
    })
  }
  return (
    <div className="flex min-w-0 flex-col">
      <button
        ref={rowRef}
        type="button"
        aria-expanded={open}
        aria-controls="run-picker-accounts"
        onClick={toggle}
        className={cn(
          '-mx-1 flex min-h-8 min-w-0 items-center gap-2 rounded-control px-1 py-1 text-left text-xs transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) focus-visible:-outline-offset-2',
          open && 'bg-(--color-fill-highlight)',
        )}
      >
        <span className={FOOTER_LABEL_CLASS}>Account</span>
        <span className="min-w-0 flex-1 truncate text-(--color-text)">{shown?.label ?? 'Choose an account'}</span>
        {shown && <AccountState account={shown} providerId={providerId} usage={usage} />}
        <ChevronRight size={12} aria-hidden="true" className="mr-1 shrink-0 text-(--color-text-muted)" />
      </button>
      {open && (
        <div
          ref={menuRef}
          data-run-account-menu=""
          // Out of the band's flow, beside the picker: nothing in the picker moves.
          className={cn(
            MENU_PANEL_CLASS,
            'absolute bottom-0 z-10',
            side === 'left' ? 'right-[calc(100%+1rem)]' : 'left-[calc(100%+1rem)]',
          )}
          style={{ width: MENU_WIDTH_PX }}
        >
          <div aria-hidden="true" className={MENU_GROUP_HEADING_CLASS}>{props.providerLabel} accounts</div>
          {/* A pick closes the menu, as in a native menu; the picker stays open. */}
          <AccountList {...props} onPick={(id) => { props.onPick(id); close(true) }} />
        </div>
      )}
    </div>
  )
}

/** The provider's accounts as radios, with a line on what the check means. */
function AccountList({ providerId, providerLabel, accounts, usage, locked, inUse, onPick, onPickAndClose, onReconnect, shape }: AccountRowProps) {
  const signedOut = accounts.filter((account) => account.status === 'needs_reconnect')
  const checked = locked?.id ?? inUse?.id ?? null
  const movedTo = inUse && inUse.id !== checked ? inUse : null
  const onKeyDown = (id: string) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    onPickAndClose(id)
  }
  const rowClass = cn(MENU_ITEM_CLASS, shape === 'group' ? 'min-h-(--phone-control) text-sm' : 'min-h-8')
  return (
    <>
      <div id="run-picker-accounts" role="radiogroup" aria-label={`${providerLabel} account`} className="flex flex-col">
        {accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            role="radio"
            aria-checked={checked === account.id}
            onClick={() => onPick(account.id)}
            onKeyDown={onKeyDown(account.id)}
            className={rowClass}
          >
            <span className="min-w-0 flex-1 truncate text-(--color-text)">{account.label}</span>
            {movedTo?.id === account.id && (
              <StatusChip status={STATUS.inUse} data-in-use="" />
            )}
            <AccountState account={account} providerId={providerId} usage={usage} />
            <Check size={13} aria-hidden="true" className={checked === account.id ? 'opacity-100' : 'opacity-0'} />
          </button>
        ))}
      </div>
      {(movedTo && locked) || shape === 'menu' ? (
        <p className="px-2 pt-0.5 pb-1 text-meta text-(--color-text-muted)">
          {movedTo && locked
            ? `Back on ${locked.label} when its limit resets.`
            : 'Starts on the checked account and moves to the next one when it hits a limit.'}
        </p>
      ) : null}
      {/* Beside the radios, not inside one: a radio holds no second control. */}
      {signedOut.map((account) => (
        <Button key={account.id} type="button" size="xs" variant="quiet" className="mt-0.5 ml-1 self-start" onClick={onReconnect}>
          Reconnect {account.label}…
        </Button>
      ))}
    </>
  )
}

const QUOTA_TONE_CLASS = {
  muted: 'text-(--color-text-muted)',
  warning: 'text-(--accent-orange-text)',
  error: 'text-(--color-error)',
} as const

/**
 * Each of the account's limits, in % used as Settings → Model providers shows
 * them (`5h 12% · 7d 100%`), the one it hit in red; reset times and other
 * models' limits are in the tooltip. A signed-out account says Reconnect; a
 * cooling account says so until its numbers are known.
 */
function AccountState({ account, providerId, usage }: { account: StoredCredential; providerId: string; usage: boolean }) {
  const query = useProviderUsageQuery(providerId, usage && (account.status === 'ready' || account.status === 'cooling_down'), account.id)
  if (account.status === 'needs_reconnect') return <Chip tone="error">Reconnect</Chip>
  const quota = usage ? quotaSegments(query.data) : null
  const cooling = account.status === 'cooling_down'
  if (quota === null) return cooling ? <Chip tone="warning">Cooling down</Chip> : null
  // A cooling account whose numbers show no limit hit (a short rate limit) still says it is cooling.
  const coolingNote = cooling && !quota.segments.some((s) => s.tone === 'error')
  return (
    <>
      {coolingNote && <Chip tone="warning">Cooling down</Chip>}
      {/* `title` becomes the app's tooltip (TitleTooltipLayer). */}
      <span data-account-usage="" title={quota.detail} className="max-w-[15rem] min-w-0 truncate font-mono text-meta tabular-nums text-(--color-text-muted)">
        {quota.segments.map((segment, index) => (
          <span key={index}>
            {index > 0 && <span aria-hidden="true" className="opacity-60"> · </span>}
            <span className={QUOTA_TONE_CLASS[segment.tone]}>{segment.text}</span>
          </span>
        ))}
      </span>
    </>
  )
}
