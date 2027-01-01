import { formatDuration } from '@/utils/format'
import type { ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTouchFirst } from '@/hooks/use-touch-first'
import { ProviderUsageError, isSnapshotExpired, snapshotUpdatedAtMs } from '@/lib/provider-usage'
import { usageLimitReached, type UsageLimitReached } from '@/lib/run-settings'
import { useProviderUsageQuery } from '@/queries'
import { UsagePanel, usagePlan } from './UsagePanel'
import { useNowMs } from '@/hooks/use-now-ms'

type UsageQuery = ReturnType<typeof useProviderUsageQuery>

/**
 * Milliseconds left of a "retry later" answer. Ticks once a second only while
 * one is counting down, so a quiet profile costs nothing.
 */
export function useRetryCountdown(error: unknown): number {
  const retryAt = error instanceof ProviderUsageError && error.kind === 'rate_limited' ? error.retryAtMs : null
  const now = useNowMs(retryAt !== null, 1000, retryAt ?? undefined)
  return retryAt === null ? 0 : Math.max(0, retryAt - now)
}

function UsageRefresh({ query, label, cooling, needsSignIn, onRefresh }: { query: UsageQuery; label: string; cooling: boolean; needsSignIn: boolean; onRefresh?: () => void }) {
  const busy = query.isFetching
  const paused = cooling || needsSignIn
  const reason = needsSignIn ? 'Paused until you sign in again' : cooling ? 'Paused until another request is allowed' : null
  const refresh = () => {
    void query.refresh()
    onRefresh?.()
  }
  // Touch: a glyph beside the ⋯, a pair of quiet icons, rather than one word
  // standing in for every action the ⋯ sheet holds.
  const touch = useTouchFirst()
  if (touch) {
    return (
      <Button
        type="button"
        size="icon-xs"
        variant="quiet"
        aria-label={`Refresh usage for ${label}`}
        disabled={busy || paused}
        className="touch-hit relative text-(--color-text-muted)"
        onClick={refresh}
      >
        <RefreshCw size={16} className={busy ? 'animate-spin' : undefined} aria-hidden="true" />
      </Button>
    )
  }
  const button = (
    <Button
      type="button"
      variant="quiet"
      aria-label={`Refresh usage for ${label}`}
      disabled={paused}
      pending={busy}
      // The one request that asks the daemon to skip its short cache.
      onClick={refresh}
    >
      Refresh
    </Button>
  )
  if (!reason) return button
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  )
}

function UsageSkeleton() {
  return (
    <div role="status" aria-busy="true" className="space-y-2">
      <span className="sr-only">Loading usage…</span>
      <Skeleton className="h-3 w-1/3" />
      <Skeleton className="h-1 w-full" />
    </div>
  )
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="text-meta text-(--color-text-muted)">{children}</p>
}

interface BodyProps {
  query: UsageQuery
  remainingMs: number
  label: string
  providerId: string
  /** The provider's catalogue name, so a limit named after it is not shown as a model. */
  providerLabel?: string
  credentialId?: string
  onReconnect?: () => void
  /** Panel heading; the API-key block keeps one, profiles do not. */
  title?: string
  /** Say something when the source reports nothing; otherwise stay silent. */
  emptyText?: string
  /** Say nothing for a provider without usage (the API-key block's old behaviour). */
  quietUnsupported?: boolean
}

function UsageBody({ query, remainingMs, label, providerId, providerLabel, credentialId, onReconnect, title, emptyText, quietUnsupported }: BodyProps) {
  const error = query.error
  const data = query.data
  const kind = error?.kind
  // Held numbers are only shown for 30 minutes once a refresh has failed; checked on a slow clock.
  const now = useNowMs(Boolean(error && data), 30_000)
  const expired = Boolean(error && data) && isSnapshotExpired(snapshotUpdatedAtMs(data!, query.dataUpdatedAt), now)

  // Needs a new sign-in: not "stale", and not worth showing numbers from before.
  if (kind === 'credentials') {
    return (
      <Callout
        tone="error"
        role="alert"
        title="Sign-in needs attention"
        action={onReconnect ? <Button type="button" variant="primary" onClick={onReconnect}>Reconnect</Button> : undefined}
      >
        The provider asked for a new sign-in before it would report usage.
      </Callout>
    )
  }
  if (!data && query.isLoading) return <UsageSkeleton />
  // Nothing held and nothing asked: usage is read when Refresh is pressed, not on opening.
  if (!data && !error && !query.isFetching) return <Quiet>Usage not checked yet. Press Refresh to read it.</Quiet>

  const hasData = Boolean(data && data.limits.length > 0) && !expired
  // Held numbers survive any refresh failure; they are only ever labelled "last updated".
  const stale = hasData && Boolean(error)

  let notice: ReactNode = null
  let empty: ReactNode = null
  if (kind === 'rate_limited') {
    notice = (
      <Callout tone="warning" role="status" title="Usage is rate-limited">
        {remainingMs > 0 ? `Retry in ${formatDuration(remainingMs, { whole: true })}.` : 'Retrying now.'}
        {hasData ? ' Showing the last successful update.' : ''}
      </Callout>
    )
    if (!hasData) {
      empty = (
        <div className="space-y-0.5">
          <p className="text-xs text-(--color-text)">No usage snapshot yet.</p>
          <Quiet>This does not mean the account is out of quota. Sign-in is still active.</Quiet>
        </div>
      )
    }
  } else if (kind === 'unsupported') {
    if (!hasData && !quietUnsupported) empty = <Quiet>Usage is not available here.</Quiet>
  } else if (kind === 'rejected' || kind === 'unavailable') {
    if (hasData) {
      notice = (
        <Callout tone="warning" role="status" title="Couldn't refresh usage">
          Showing the last successful update.
        </Callout>
      )
    } else {
      empty = <Quiet>Usage is unavailable right now.</Quiet>
    }
  } else if (!hasData && data && !expired && emptyText) {
    empty = <Quiet>{emptyText}</Quiet>
  }

  if (!notice && !empty && !hasData) return null
  return (
    <div className="space-y-3">
      {notice}
      {empty}
      {hasData && data && (
        <UsagePanel
          providerId={providerId}
          providerLabel={providerLabel}
          credentialId={credentialId}
          limits={data.limits}
          updatedAt={snapshotUpdatedAtMs(data, query.dataUpdatedAt)}
          stale={stale}
          footnote={stale && kind === 'rate_limited' ? 'Updates paused until retry time' : undefined}
          title={title}
          ariaLabel={title ? undefined : `Usage for ${label}`}
          // A profile's header carries the plan; the headed API-key block shows it itself.
          showPlan={Boolean(title)}
        />
      )}
    </div>
  )
}

/**
 * Owns one usage query and hands the caller its visible parts, so a profile
 * header can place the plan and Refresh while the body sits below, and
 * whether the numbers say a limit is used up (`limit`), for the status chip.
 *
 * Opening Settings asks the provider for nothing: the body shows what is
 * already held, and Refresh reads it. `auto` is for a block the user opened
 * to see usage, which reads it as it opens and then keeps it current.
 */
export function UsageScope({
  providerId,
  credentialId,
  label,
  providerLabel,
  onReconnect,
  title,
  emptyText,
  quietUnsupported,
  auto = false,
  onRefresh,
  children,
}: Omit<BodyProps, 'query' | 'remainingMs'> & {
  auto?: boolean
  /** Runs beside the usage read when Refresh is pressed. */
  onRefresh?: () => void
  children: (parts: { plan: string | null; refresh: ReactNode; body: ReactNode; limit: UsageLimitReached | null }) => ReactNode
}) {
  const query = useProviderUsageQuery(providerId, auto, credentialId)
  const remainingMs = useRetryCountdown(query.error)
  const cooling = remainingMs > 0
  const trusted = query.error?.kind !== 'credentials' ? query.data : undefined
  const plan = trusted ? usagePlan(trusted.limits) : null
  // Read at time 0 every reset is ahead: whether the numbers show a limit at
  // all. Only then does a clock tick, until the last reset passes.
  const anyReached = usageLimitReached(trusted, 0)
  const now = useNowMs(anyReached !== null, 60_000, anyReached?.resetsAt ? anyReached.resetsAt * 1000 : undefined)
  const limit = usageLimitReached(trusted, now)
  return children({
    plan,
    limit,
    refresh: <UsageRefresh query={query} label={label} cooling={cooling} needsSignIn={query.error?.kind === 'credentials'} onRefresh={onRefresh} />,
    body: (
      <UsageBody
        query={query}
        remainingMs={remainingMs}
        label={label}
        providerId={providerId}
        providerLabel={providerLabel}
        credentialId={credentialId}
        onReconnect={onReconnect}
        title={title}
        emptyText={emptyText}
        quietUnsupported={quietUnsupported}
      />
    ),
  })
}

/**
 * Provider-wide usage for a provider that is not an OAuth sign-in (API key,
 * local, cloud): the block it always had, headed "Usage", with its own Refresh.
 * `credentialId`: the hosted model's account scope, so a reading is the
 * signed-in account's and no other's.
 */
export function ProviderUsageBlock({ providerId, label, credentialId, onRefresh }: { providerId: string; label: string; credentialId?: string; onRefresh?: () => void }) {
  return (
    <UsageScope providerId={providerId} credentialId={credentialId} providerLabel={label} label={label} title="Usage" quietUnsupported onRefresh={onRefresh}>
      {({ refresh, body }) => (
        <div className="space-y-2">
          <div className="flex justify-end">{refresh}</div>
          {body}
        </div>
      )}
    </UsageScope>
  )
}
