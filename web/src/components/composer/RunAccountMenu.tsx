/**
 * RunAccountMenu — the run chip's account menu: the provider's accounts with
 * their quota, as radios. No Auto row: every session moves on when its
 * account hits a limit. The check is the session's choice (its lock, or the
 * account in use without one); "in use" marks the account it moved to when
 * that differs. A signed-out account offers Reconnect (Settings → Model
 * providers). With one account there is nowhere to move on to, so the note
 * spells out its limits and reset times instead: the way to read them on a
 * phone, which has no tooltip.
 *
 * ↑/↓ move, Enter or a click picks and closes; ←/→ and Tab move to the
 * neighbouring run menu (``onStep``). In the phone sheet (``touch``) it is a
 * group headed "Account", at touch size.
 */
import { type KeyboardEvent } from 'react'
import { Check } from 'lucide-react'

import type { StoredCredential } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Chip, StatusChip } from '@/components/ui/chip'
import { MENU_GROUP_HEADING_CLASS, MENU_ITEM_CLASS } from '@/components/ui/menu/menu-styles'
import { selectionHapticFeedback } from '@/lib/haptics'
import { quotaSegments } from '@/lib/run-settings'
import { STATUS } from '@/lib/status'
import { cn } from '@/lib/utils'
import { useProviderUsageQuery } from '@/queries/useProvidersQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { RunMenuProps } from './RunPicker'
import { radioMenuKeyDown, useRadioMenu } from './radio-menu'

export function RunAccountMenu({ settings, onDone, onStep, touch = false }: RunMenuProps) {
  const setRun = useAgentStore((s) => s.setSessionRunSettings)
  const { listRef, radios } = useRadioMenu(touch)
  const provider = settings.providerInfo
  const accounts = settings.accounts ?? []
  const locked = settings.pinnedAccount
  const inUse = settings.inUseAccount
  const checked = locked?.id ?? inUse?.id ?? null
  const movedTo = inUse && inUse.id !== checked ? inUse : null
  const signedOut = accounts.filter((account) => account.status === 'needs_reconnect')
  // The hosted model's one account is the signed-in OpenAgentd account: its
  // allowance is read per account, and there is nothing to lock a session to.
  const hosted = provider?.kind === 'account'
  const usage = provider?.supports_credential_usage === true || hosted
  const providerId = provider?.id ?? settings.provider
  const providerLabel = provider?.label ?? settings.provider
  const only = accounts.length === 1 ? accounts[0] : null
  // The same query as the row's, so no second request goes out.
  const onlyUsage = useProviderUsageQuery(providerId, usage && only !== null && (only.status === 'ready' || only.status === 'cooling_down'), only?.id)
  const note = movedTo && locked
    ? `Back on ${locked.label} when its limit resets.`
    : only
      ? (usage ? quotaSegments(onlyUsage.data)?.detail ?? null : null)
      : touch ? null : 'Starts on the checked account and moves to the next one when it hits a limit.'

  const pick = (id: string) => {
    selectionHapticFeedback()
    if (!hosted && id !== locked?.id) void setRun({ credentialId: id })
    if (!touch) onDone()
  }
  const reconnect = () => {
    onDone()
    useSettingsStore.getState().openSettings('models')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Reconnect is a button under the radios: Tab reaches it while one is signed out.
    radioMenuKeyDown(event, radios(), (at) => pick(accounts[at].id), onStep, signedOut.length > 0)
  }

  const rowClass = cn(MENU_ITEM_CLASS, touch ? 'min-h-(--phone-control) text-sm' : 'min-h-8')
  return (
    <div data-run-picker="" data-run-menu="account" data-account-list="" className="flex min-w-0 flex-col" onKeyDown={onKeyDown}>
      <div aria-hidden="true" className={cn(MENU_GROUP_HEADING_CLASS, 'flex gap-2')}>
        {touch ? <><span>Account</span>{!only && <span className="ml-auto">moves on at a limit</span>}</> : <span>{providerLabel} accounts</span>}
      </div>
      <div ref={listRef} id="run-picker-accounts" role="radiogroup" aria-label={`${providerLabel} account`} className="flex flex-col">
        {accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            role="radio"
            aria-checked={checked === account.id}
            tabIndex={checked === account.id ? 0 : -1}
            onClick={() => pick(account.id)}
            className={rowClass}
          >
            {/* The name keeps at least 6 characters; the usage beside it is what gets cut. */}
            <span className="min-w-[6ch] flex-1 truncate text-(--color-text)">{account.label}</span>
            {movedTo?.id === account.id && (
              <StatusChip status={STATUS.inUse} data-in-use="" />
            )}
            <AccountState account={account} providerId={providerId} usage={usage} keyed={!hosted && account.kind === 'api_key'} />
            <Check size={12} aria-hidden="true" className={checked === account.id ? 'opacity-100' : 'opacity-0'} />
          </button>
        ))}
      </div>
      {note ? <p className="px-2 pt-0.5 pb-1 text-meta text-(--color-text-muted)">{note}</p> : null}
      {/* Beside the radios, not inside one: a radio holds no second control. */}
      {signedOut.map((account) => (
        <Button key={account.id} type="button" size="xs" variant="quiet" className="mt-0.5 ml-1 self-start" onClick={reconnect}>
          Reconnect {account.label}…
        </Button>
      ))}
    </div>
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
function AccountState({ account, providerId, usage, keyed }: { account: StoredCredential; providerId: string; usage: boolean; keyed: boolean }) {
  const query = useProviderUsageQuery(providerId, usage && (account.status === 'ready' || account.status === 'cooling_down'), account.id)
  if (account.status === 'needs_reconnect') return <Chip tone="error">Reconnect</Chip>
  if (account.status === 'rejected') return <Chip tone="error">Key rejected</Chip>
  const quota = usage ? quotaSegments(query.data) : null
  const cooling = account.status === 'cooling_down'
  if (quota === null) {
    if (cooling) return <Chip tone="warning">Cooling down</Chip>
    // A key whose provider reports no balance: say so, rather than leave a gap.
    return keyed ? <span data-account-usage="" title="This provider doesn't report a balance for its keys" className="font-mono text-meta text-(--color-text-muted)">No balance</span> : null
  }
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
