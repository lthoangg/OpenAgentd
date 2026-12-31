import { useEffect, useState, type ReactNode } from 'react'
import { MoreHorizontal } from 'lucide-react'

import { listProviderModels, type ProviderInfo, type StoredCredential } from '@/api/client'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { useTouchFirst } from '@/hooks/use-touch-first'
import { Button } from '@/components/ui/button'
import { Chip, StatusChip } from '@/components/ui/chip'
import { InlineCode } from '@/components/ui/inline-code'
import { TEXT } from '@/components/settings/tokens'
import { STATUS } from '@/lib/status'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import {
  useDeleteProviderCredentialMutation,
  useDisconnectOauthProviderMutation,
  useUpdateProviderCredentialMutation } from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import { cn } from '@/lib/utils'
import { failureToast } from '@/lib/failure-toast'
import type { UsageLimitReached } from '@/lib/run-settings'
import { UsageScope } from './ProfileUsage'
import { supportsCredentialUsage, supportsUsage } from './providerUtils'

/** `1h 42m`, `12m`, `40s` until `untilS` (unix seconds). */
function formatCountdown(untilS: number, nowMs: number): string {
  const left = Math.max(0, Math.round(untilS - nowMs / 1000))
  const h = Math.floor(left / 3600)
  const m = Math.floor((left % 3600) / 60)
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`
  if (m > 0) return `${m}m`
  return `${left}s`
}

const COOLDOWN_LABEL: Record<string, string> = {
  rate_limit: 'Rate-limited',
  quota: 'Usage limit reached',
  spend_limit: 'Spend limit reached',
  auth: 'Rejected',
  // A usage reading said the account is at its limit; the server cooled it
  // until the reset, so the row says so like the numbers do.
  usage_limit: 'Usage limit reached',
}

/** Ticks only while mounted, i.e. only for a credential that is cooling down. */
function CooldownPill({ reason, until }: { reason: string | null; until: number | null }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!until) return undefined
    const t = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(t)
  }, [until])
  return (
    <Chip tone="warning">
      {COOLDOWN_LABEL[reason ?? ''] ?? 'Cooling down'}
      {until ? ` · resets in ${formatCountdown(until, now)}` : ''}
    </Chip>
  )
}

/** What the row is, in words: Signed in (an account) or API key. */
function kindLabel(c: StoredCredential): string {
  return c.kind === 'oauth' ? 'Signed in' : 'API key'
}

/**
 * The limit the row's own usage numbers show used up, unless the pool
 * already says why the account is out: before any request fails, and after
 * a restart (cooldowns live in memory), the numbers are all there is. A short
 * rate-limit cooldown gives way to the longer usage limit.
 */
function shownLimit(c: StoredCredential, limit: UsageLimitReached | null): UsageLimitReached | null {
  if (!limit) return null
  if (c.status === 'ready') return limit
  if (c.status === 'cooling_down' && c.cooldown_reason === 'rate_limit') return limit
  return null
}

function StatusChips({ c, ctx, limit }: { c: StoredCredential; ctx: RowContext; limit: UsageLimitReached | null }) {
  if (ctx.envPinned) return <Chip>Standby</Chip>
  return (
    <>
      {/* Never next to "Skipped": a used-up reading is the fact the server
          turns into the cooldown that takes the account out of the rotation,
          so the row drops "Next" as soon as its own numbers say so. */}
      {c.next && ctx.count > 1 && !limit && <StatusChip status={STATUS.next} />}
      {limit && <CooldownPill reason={limit.reason} until={limit.resetsAt} />}
      {c.status === 'ready' && !limit && <StatusChip status={STATUS.ready} />}
      {c.status === 'disabled' && <Chip>Hidden</Chip>}
      {c.status === 'needs_reconnect' && <Chip tone="error">Reconnect required</Chip>}
      {c.status === 'rejected' && <Chip tone="error">Key rejected</Chip>}
      {c.status === 'cooling_down' && !limit && <CooldownPill reason={c.cooldown_reason} until={c.cooldown_until} />}
    </>
  )
}

/**
 * The line under a row that says what its status means, so "Next" or
 * "Standby" never lives only in a tooltip. A ready row with nothing to add
 * has none: its group's heading says how it is used.
 */
function rowCaption(c: StoredCredential, ctx: RowContext, limit: UsageLimitReached | null): string | null {
  if (ctx.envPinned) {
    return `Standby: not used while ${ctx.provider.env_var || 'the environment variable'} is set.`
  }
  if (c.disabled || c.status === 'disabled') return 'Hidden: saved, but not used until you show it.'
  if (c.status === 'needs_reconnect') return `${ctx.provider.label} ended this sign-in. It is skipped until you reconnect.`
  if (c.status === 'rejected') return `${ctx.provider.label} rejected this key. Replace it, or test it again.`
  if (c.status === 'cooling_down' || limit) return 'Skipped until its limit resets.'
  if (!c.next || ctx.count < 2) return null
  return c.backup && ctx.hasRotation ? `Used until a ${ctx.noun} in rotation resets.` : 'The next new session starts here.'
}

/** API-key "Show usage": the provider's key-level usage under that key, opened on demand. */
function KeyUsage({ providerId, providerLabel, credentialId, label }: { providerId: string; providerLabel: string; credentialId: string; label: string }) {
  return (
    <UsageScope providerId={providerId} providerLabel={providerLabel} credentialId={credentialId} label={label} title="Usage" emptyText="Usage is unavailable right now." auto>
      {({ body }) => body}
    </UsageScope>
  )
}

// Rows of the open provider, split by a hairline: the provider list around
// them is the one frame (DESIGN.md → Long lists are rows).
const ROW_BORDER = 'border-b border-(--color-border-subtle) last:border-b-0'

/**
 * One profile's header line (identity left; Refresh, a visible Reconnect/Show
 * when needed, and the ⋯ menu right), a caption, and the usage below.
 * Wrapping, not squeezing: on a narrow screen the actions drop under the name.
 */
function ProfileShell({
  identity,
  actions,
  note,
  body,
  className,
  ...rest
}: {
  identity: ReactNode
  actions?: ReactNode
  note?: ReactNode
  body?: ReactNode
  className?: string
  'data-credential-id'?: string
}) {
  return (
    <div role="listitem" className={cn(ROW_BORDER, 'py-3', className)} {...rest}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-x-2 gap-y-1">{identity}</div>
        {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
      {note}
      {body && <div className="mt-3">{body}</div>}
    </div>
  )
}

/**
 * The sign-in itself, for a provider that reports usage but not per account
 * (or has no stored accounts): one explicit row, never an outer block.
 */
export function ProviderSignInRow({
  provider,
  accountInUse,
  onReconnect,
}: {
  provider: ProviderInfo
  /** Stored accounts exist, so this is the usage of the one next in turn. */
  accountInUse: boolean
  onReconnect?: () => void
}) {
  return (
    <div role="list" aria-label={`${provider.label} sign-in`}>
      <UsageScope providerId={provider.id} providerLabel={provider.label} label="Provider sign-in" onReconnect={onReconnect} emptyText="No usage details reported.">
        {({ plan, refresh, body }) => (
          <ProfileShell
            identity={
              <>
                <span className={TEXT.label}>Provider sign-in</span>
                {plan && <Chip>{plan}</Chip>}
                {accountInUse && <span className="text-meta text-(--color-text-muted)">Next account</span>}
              </>
            }
            actions={refresh}
            body={body}
          />
        )}
      </UsageScope>
    </div>
  )
}

interface RowContext {
  provider: ProviderInfo
  count: number
  /** An exported environment key or token is in force, so the stored ones wait on standby. */
  envPinned: boolean
  /** "account" for a sign-in, "key" for an API key. */
  noun: 'account' | 'key'
  busy: boolean
  /** Some account is in the rotation, so a backup waits for it. */
  hasRotation: boolean
  testingId: string | null
  usageOpen: string | null
  onReconnect?: (credentialId: string) => void
  startRename: (c: StoredCredential) => void
  setBackup: (c: StoredCredential) => void
  toggle: (c: StoredCredential) => void
  test: (c: StoredCredential) => void
  toggleUsage: (c: StoredCredential) => void
  askRemove: (id: string) => void
  renaming: { id: string; value: string } | null
  setRenaming: (value: { id: string; value: string } | null) => void
  saveRename: () => void
}

function RenameForm({ c, ctx }: { c: StoredCredential; ctx: RowContext }) {
  const { renaming, setRenaming, saveRename } = ctx
  if (renaming?.id !== c.id) return null
  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        saveRename()
      }}
    >
      <Input
        autoFocus
        aria-label={`New name for ${c.label}`}
        value={renaming.value}
        onChange={(e) => setRenaming({ id: c.id, value: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setRenaming(null)
        }}
        className="h-7 max-w-56 text-xs pointer-coarse:h-9"
      />
      <Button type="button" size="sm" variant="quiet" onClick={() => setRenaming(null)}>Cancel</Button>
      <Button type="submit" size="sm" variant="primary">Save</Button>
    </form>
  )
}

/**
 * The one action set for an API key and a signed-in account alike: Rename,
 * Use as backup / Move to rotation, Test, Reconnect, Hide, and Remove or Sign out. Always visible as one button, so it works on
 * touch and from the keyboard.
 */
function ManageMenu({ c, ctx }: { c: StoredCredential; ctx: RowContext }) {
  const { count, busy, onReconnect, provider } = ctx
  const isOauth = ctx.noun === 'account'
  const canTest = !c.disabled && c.status !== 'needs_reconnect' && ctx.testingId === null
  const canShowUsage = !isOauth && supportsCredentialUsage(provider) && count > 1 && c.status !== 'needs_reconnect' && !c.disabled
  // One account has no rotation to leave, only one to come back to.
  const canSetBackup = count > 1 || c.backup
  const backupLabel = c.backup ? 'Move to rotation' : 'Use as backup'
  const touch = useTouchFirst()
  const [sheetOpen, setSheetOpen] = useState(false)
  if (touch) {
    // Touch: one sheet in iOS's order: check it, then what it is called
    // and used for, then hide, then the way out, each group apart.
    const sheetItems: ActionSheetItem[] = [
      { id: 'test', label: 'Test', disabled: !canTest, run: () => ctx.test(c) },
      ...(onReconnect ? [{ id: 'reconnect', label: 'Reconnect', run: () => onReconnect(c.id) }] : []),
      ...(canShowUsage ? [{ id: 'usage', label: ctx.usageOpen === c.id ? 'Close usage' : 'Show usage', run: () => ctx.toggleUsage(c) }] : []),
      { id: 'rename', label: 'Rename', separatorBefore: true, run: () => ctx.startRename(c) },
      ...(canSetBackup ? [{ id: 'backup', label: backupLabel, disabled: busy, run: () => ctx.setBackup(c) }] : []),
      { id: 'toggle', label: c.disabled ? 'Show' : 'Hide', separatorBefore: true, run: () => ctx.toggle(c) },
      { id: 'remove', label: isOauth ? 'Sign out…' : 'Remove…', danger: true, separatorBefore: true, run: () => ctx.askRemove(c.id) },
    ]
    return (
      <>
        <Button
          type="button"
          size="icon-xs"
          variant="quiet"
          aria-label={`More actions for ${c.label || c.id}`}
          className="touch-hit relative text-(--color-text-muted)"
          onClick={() => setSheetOpen(true)}
        >
          <MoreHorizontal size={16} aria-hidden="true" />
        </Button>
        <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={c.label || c.id} description={kindLabel(c)} items={sheetItems} />
      </>
    )
  }
  const items: ReactNode[] = [
    <DropdownItem key="rename" onSelect={() => ctx.startRename(c)}>Rename</DropdownItem>,
    canSetBackup ? <DropdownItem key="backup" disabled={busy} onSelect={() => ctx.setBackup(c)}>{backupLabel}</DropdownItem> : null,
    <DropdownItem key="test" disabled={!canTest} onSelect={() => ctx.test(c)}>Test</DropdownItem>,
    onReconnect ? <DropdownItem key="reconnect" onSelect={() => onReconnect(c.id)}>Reconnect</DropdownItem> : null,
    canShowUsage ? (
      <DropdownItem key="usage" onSelect={() => ctx.toggleUsage(c)}>
        {ctx.usageOpen === c.id ? 'Close usage' : 'Show usage'}
      </DropdownItem>
    ) : null,
    <DropdownItem key="toggle" onSelect={() => ctx.toggle(c)}>{c.disabled ? 'Show' : 'Hide'}</DropdownItem>,
    <DropdownItem key="remove" className="text-(--color-error)" onSelect={() => ctx.askRemove(c.id)}>
      {isOauth ? 'Sign out…' : 'Remove…'}
    </DropdownItem>,
  ].filter(Boolean)
  return (
    <Dropdown
      aria-label={`More actions for ${c.label || c.id}`}
      trigger={<MoreHorizontal size={14} aria-hidden="true" />}
      align="end"
      className="h-7 min-w-0 gap-1 bg-transparent px-1.5 text-(--color-text-muted) hover:bg-(--color-fill-hover) hover:text-(--color-text)"
    >
      {items}
    </Dropdown>
  )
}

/**
 * One row for every stored credential: its name, what kind it is, its status
 * in words, then a caption when the status needs one. Usage (`refresh`, `body`) comes from the caller; a plain row has none.
 */
function CredentialRow({
  c,
  ctx,
  plan = null,
  limit: usageLimit = null,
  refresh,
  body,
}: {
  c: StoredCredential
  ctx: RowContext
  plan?: string | null
  /** What the row's usage numbers say is used up, if anything. */
  limit?: UsageLimitReached | null
  refresh?: ReactNode
  body?: ReactNode
}) {
  const renamingThis = ctx.renaming?.id === c.id
  const needsReconnect = c.status === 'needs_reconnect'
  const settingsText = Object.entries(c.settings).map(([k, v]) => `${k}=${v}`).join('  ')
  const limit = shownLimit(c, usageLimit)
  const caption = ctx.testingId === c.id ? 'Checking…' : rowCaption(c, ctx, limit)
  return (
    <ProfileShell
      data-credential-id={c.id}
      className={undefined}
      identity={
        renamingThis ? (
          <RenameForm c={c} ctx={ctx} />
        ) : (
          <>
            <span className={TEXT.label}>{c.label || c.id}</span>
            <Chip>{kindLabel(c)}</Chip>
            {c.hint && <span className="font-mono text-meta text-(--color-text-muted)">{c.hint}</span>}
            {plan && <Chip>{plan}</Chip>}
            <StatusChips c={c} ctx={ctx} limit={limit} />
          </>
        )
      }
      actions={
        <>
          {refresh}
          {needsReconnect && ctx.onReconnect && (
            <Button type="button" size="sm" variant="primary" onClick={() => ctx.onReconnect?.(c.id)}>Reconnect</Button>
          )}
          {c.disabled && (
            <Button type="button" size="sm" variant="quiet" onClick={() => ctx.toggle(c)}>Show</Button>
          )}
          <ManageMenu c={c} ctx={ctx} />
        </>
      }
      note={
        renamingThis ? undefined : (
          <>
            {caption && <p aria-live="polite" className="mt-1 text-meta leading-relaxed text-(--color-text-muted)">{caption}</p>}
            {settingsText && <p className="mt-0.5 truncate font-mono text-meta text-(--color-text-muted)">{settingsText}</p>}
          </>
        )
      }
      body={body}
    />
  )
}

/** An enabled, signed-in account: it owns a usage query for as long as the row is mounted. */
function ActiveOAuthRow({ c, ctx }: { c: StoredCredential; ctx: RowContext }) {
  return (
    <UsageScope
      providerId={ctx.provider.id}
      providerLabel={ctx.provider.label}
      credentialId={c.id}
      label={c.label || c.id}
      onReconnect={ctx.onReconnect ? () => ctx.onReconnect?.(c.id) : undefined}
      emptyText="No usage details reported."
    >
      {({ plan, refresh, body, limit }) => <CredentialRow c={c} ctx={ctx} plan={plan} limit={limit} refresh={refresh} body={body} />}
    </UsageScope>
  )
}

/** A group's heading and the line that says how its accounts are used. */
function GroupHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h4 className={TEXT.title}>{title}</h4>
      <p className="text-meta leading-relaxed text-(--color-text-muted)">{children}</p>
    </div>
  )
}

/** A provider's stored keys or OAuth accounts: the rotation, then the backups. */
export function CredentialList({
  provider,
  onReconnect,
}: {
  provider: ProviderInfo
  /** OAuth: sign in again to this account. */
  onReconnect?: (credentialId: string) => void
}) {
  const credentials = provider.stored_credentials ?? []
  const isOauth = provider.kind === 'oauth'
  const envPinned = Boolean(provider.env_pinned)
  const perAccountUsage = isOauth && supportsCredentialUsage(provider)
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  const [usageOpen, setUsageOpen] = useState<string | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const update = useUpdateProviderCredentialMutation()
  const remove = useDeleteProviderCredentialMutation()
  const signOut = useDisconnectOauthProviderMutation()
  const push = useToastStore((s) => s.push)

  const fail = (title: string, err: unknown) => push(failureToast(title, err))
  const noun = isOauth ? 'account' : 'key'

  const setBackup = (c: StoredCredential) =>
    update.mutate(
      { providerId: provider.id, credentialId: c.id, body: { backup: !c.backup } },
      {
        onError: (err) => fail("Couldn't move", err),
        onSuccess: () => push({ tone: 'success', title: c.backup ? `${c.label || 'It'} is in rotation` : `${c.label || 'It'} is now a backup` }),
      },
    )

  const toggle = (c: StoredCredential) =>
    update.mutate(
      { providerId: provider.id, credentialId: c.id, body: { disabled: !c.disabled } },
      { onError: (err) => fail(c.disabled ? "Couldn't show" : "Couldn't hide", err) },
    )

  const test = async (c: StoredCredential) => {
    const name = c.label || c.id
    setTestingId(c.id)
    try {
      const { models } = await listProviderModels(provider.id, { credential_id: c.id })
      if (models.length > 0) {
        push({ tone: 'success', title: 'Verified', description: `${name}: ${models.length} models available.` })
      } else {
        push({ tone: 'error', title: "Couldn't verify", description: `${provider.label} did not accept ${name}.` })
      }
    } catch (err) {
      fail("Couldn't verify", err)
    } finally {
      setTestingId(null)
    }
  }

  const saveRename = () => {
    if (!renaming) return
    const label = renaming.value.trim()
    const id = renaming.id
    setRenaming(null)
    if (!label) return
    update.mutate({ providerId: provider.id, credentialId: id, body: { label } }, { onError: (err) => fail("Couldn't rename", err) })
  }

  const doRemove = async (c: StoredCredential) => {
    setConfirmRemove(null)
    try {
      if (isOauth) await signOut.mutateAsync({ providerId: provider.id, credentialId: c.id })
      else await remove.mutateAsync({ providerId: provider.id, credentialId: c.id })
      push({ tone: 'success', title: isOauth ? 'Signed out' : 'Key removed', description: c.label })
    } catch (err) {
      fail(isOauth ? "Couldn't sign out" : "Couldn't remove key", err)
    }
  }

  if (credentials.length === 0 && !envPinned) return null

  const rotation = credentials.filter((c) => !c.backup)
  const backups = credentials.filter((c) => c.backup)

  const ctx: RowContext = {
    provider,
    count: credentials.length,
    envPinned,
    noun,
    busy: update.isPending,
    hasRotation: rotation.length > 0,
    testingId,
    usageOpen,
    onReconnect,
    startRename: (c) => setRenaming({ id: c.id, value: c.label }),
    setBackup,
    toggle,
    test: (c) => { void test(c) },
    toggleUsage: (c) => setUsageOpen(usageOpen === c.id ? null : c.id),
    askRemove: setConfirmRemove,
    renaming,
    setRenaming,
    saveRename,
  }

  const row = (c: StoredCredential) => {
    // "Hidden" is not "signed out": only a hidden or signed-out account skips usage.
    const usageActive = isOauth && perAccountUsage && supportsUsage(provider) && !c.disabled && c.status !== 'disabled' && c.status !== 'needs_reconnect'
    if (usageActive) return <ActiveOAuthRow key={c.id} c={c} ctx={ctx} />
    return (
      <CredentialRow
        key={c.id}
        c={c}
        ctx={ctx}
        body={usageOpen === c.id ? <KeyUsage providerId={provider.id} providerLabel={provider.label} credentialId={c.id} label={c.label || c.id} /> : undefined}
      />
    )
  }
  const removing = credentials.find((c) => c.id === confirmRemove)

  // Only several entries make a rotation worth naming; while an exported key
  // is in force the stored ones are not used at all.
  const showGroups = !envPinned && (credentials.length > 1 || backups.length > 0)

  return (
    <div className="space-y-2">
      {showGroups && rotation.length > 0 && (
        <GroupHead title="In rotation">Each new session starts on the next {noun} and stays on it until it hits its limit.</GroupHead>
      )}
      <div role="list" aria-label={`${provider.label} ${noun}s`}>
        {envPinned && (
          <div role="listitem" className={`${ROW_BORDER} py-3`}>
            {isOauth && perAccountUsage ? (
              // The exported credential has its own usage, read without an account id.
              <UsageScope providerId={provider.id} providerLabel={provider.label} label="From environment" emptyText="No usage details reported.">
                {({ plan, refresh, body }) => (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                      <div className="flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className={TEXT.label}>From environment</span>
                        {provider.env_var && <InlineCode>{provider.env_var}</InlineCode>}
                        {plan && <Chip>{plan}</Chip>}
                        <StatusChip status={STATUS.inUse} />
                        <Chip>Read-only</Chip>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">{refresh}</div>
                    </div>
                    <p className="text-meta leading-relaxed text-(--color-text-muted)">
                      Set in the environment when OpenAgentd started. Stored {noun}s are on standby while it is set.
                    </p>
                    {body}
                  </div>
                )}
              </UsageScope>
            ) : (
              <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2.5">
                <Chip mono className="mt-0.5">env</Chip>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={TEXT.label}>From environment</span>
                    {provider.env_var && <InlineCode>{provider.env_var}</InlineCode>}
                    <StatusChip status={STATUS.inUse} />
                    <Chip>Read-only</Chip>
                  </div>
                  <p className="mt-0.5 text-meta leading-relaxed text-(--color-text-muted)">
                    Set in the environment when OpenAgentd started. Stored {noun}s are on standby while it is set.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
        {(showGroups ? rotation : credentials).map(row)}
      </div>
      {showGroups && backups.length > 0 && (
        <>
          <GroupHead title="Backup">
            {rotation.length > 0 ? `Used only while every ${noun} in rotation is at its limit.` : `With no ${noun} in rotation, these are used from the top down.`}
          </GroupHead>
          <div role="list" aria-label={`${provider.label} backup ${noun}s`}>{backups.map(row)}</div>
        </>
      )}
      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(open) => { if (!open) setConfirmRemove(null) }}
        title={isOauth ? `Sign out of "${removing?.label ?? ''}"?` : `Remove the key "${removing?.label ?? ''}"?`}
        description={isOauth
          ? 'OpenAgentd signs out of this account. Sign in again to use it.'
          : 'The key is deleted from this computer. Add it again to use it.'}
        confirmLabel={isOauth ? 'Sign out' : 'Remove key'}
        onConfirm={() => (removing ? doRemove(removing) : undefined)}
      />
    </div>
  )
}
