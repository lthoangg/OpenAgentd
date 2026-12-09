/**
 * One turn in detail: a fact strip (when, where, which model, how long, how
 * much), then the span waterfall with the selected span's attributes beside
 * it (over it on phones).
 */
import { useMemo, type ReactNode } from 'react'
import { SearchX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { EmptyState } from '@/components/ui/empty-state'
import { LoadError } from '@/components/ui/load-error'
import { StatusChip } from '@/components/ui/chip'
import { STATUS } from '@/lib/status'
import { Skeleton } from '@/components/ui/skeleton'
import { Term } from '@/components/ui/term'
import { useIsMobile } from '@/hooks/use-mobile'
import { useTraceDetailQuery } from '@/queries'
import { formatDateTime, formatFullDateTime } from '@/utils/format'
import { formatCompact, formatMs, formatShortId, formatSpend } from '@/utils/telemetryFormat'
import { useTelemetryStore } from '@/stores/useTelemetryStore'
import { traceSummary, workspaceName } from './model'
import { ModelId } from './ModelId'
import { SpanDetailPanel } from './SpanDetailPanel'
import { Waterfall } from './Waterfall'

function Fact({ label, children, title, className }: { label: ReactNode; children: ReactNode; title?: string; className?: string }) {
  return (
    <div className={`flex min-w-0 flex-col gap-0.5 bg-(--bg-card) px-3 py-2 ${className ?? ''}`}>
      <dt className="text-meta text-(--color-text-muted)">{label}</dt>
      <dd className="truncate text-xs text-(--color-text)" title={title}>{children}</dd>
    </div>
  )
}

export function TraceView({
  traceId,
  days,
  onOpenSession,
}: {
  traceId: string
  /** Range the trace was listed in; the lookup scans that window. */
  days: number
  onOpenSession?: (sessionId: string) => void
}) {
  const isMobile = useIsMobile()
  const { data, isPending, isError, isFetching, refetch } = useTraceDetailQuery(traceId, days)
  const selectedSpanId = useTelemetryStore((s) => s.spanId)
  const setSelectedSpanId = useTelemetryStore((s) => s.selectSpan)
  const setDays = useTelemetryStore((s) => s.setDays)
  const summary = useMemo(() => (data ? traceSummary(data.spans) : null), [data])
  const selectedSpan = data?.spans.find((s) => s.span_id === selectedSpanId) ?? null

  if (isPending) {
    return (
      <div aria-busy="true" aria-label="Loading trace" className="flex flex-col gap-4 p-3 sm:p-4">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (isError) {
    return <LoadError message="Couldn't load this turn." onRetry={() => void refetch()} retrying={isFetching} className="m-3 sm:m-4" />
  }

  if (!data || !summary) {
    return (
      <EmptyState
        icon={SearchX}
        title="Trace not found"
        body={days < 90
          ? `It isn't in the last ${days === 1 ? '24 hours' : `${days} days`}. It may be older, or already removed by Settings → Sessions.`
          : 'It may have been removed by Settings → Sessions.'}
        action={days < 90 && (
          <Button size="sm" variant="secondary" onClick={() => setDays(90)}>
            Search the last 90 days
          </Button>
        )}
      />
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div className="@container flex min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 truncate text-xs text-(--color-text-muted)">
            {summary.agentName && <span className="font-mono text-(--color-text)">{summary.agentName}</span>}
            {summary.agentName && ' · '}
            {formatDateTime(new Date(summary.startMs))}
          </p>
          <div className="flex items-center gap-2">
            {/* The id stays readable when the clipboard is unavailable (an insecure context). */}
            <span data-trace-id className="flex items-center gap-0.5 font-mono text-meta text-(--color-text-muted)" title={traceId}>
              trace {formatShortId(traceId)}
              <CopyButton label="Copy trace ID" text={traceId} size="toolbar" />
            </span>
            {summary.sessionId && onOpenSession && (
              <Button size="sm" variant="secondary" onClick={() => onOpenSession(summary.sessionId!)}>
                Open session
              </Button>
            )}
          </div>
        </div>

        <dl
          aria-label="Turn summary"
          className="grid shrink-0 grid-cols-2 gap-px overflow-hidden rounded-surface border border-(--color-border-subtle) bg-(--color-border-subtle) @xl:grid-cols-4 @5xl:grid-cols-7"
        >
          <Fact label="Started" title={formatFullDateTime(new Date(summary.startMs))}>
            {formatDateTime(new Date(summary.startMs))}
          </Fact>
          <Fact label="Workspace" title={summary.workspace ?? undefined}>
            {summary.workspace === undefined ? '-' : workspaceName(summary.workspace)}
          </Fact>
          <Fact label="Model" title={summary.providerModel ?? undefined}>
            {summary.providerModel ? <ModelId id={summary.providerModel} /> : '-'}
          </Fact>
          <Fact label={<Term definition="turnDuration">Duration</Term>}>
            <span className="font-mono">{formatMs(summary.durationMs)}</span>
          </Fact>
          <Fact label="Tokens in / out">
            <span className="font-mono">
              {formatCompact(summary.inputTokens)} / {formatCompact(summary.outputTokens)}
            </span>
          </Fact>
          <Fact label={<Term definition="spendEstimate">Spend (est.)</Term>}>
            <span className="font-mono">{formatSpend(summary.cost)}</span>
          </Fact>
          {/* Seventh cell: fills the last row so no empty cell shows. */}
          <Fact label="Status" className="col-span-2 @5xl:col-span-1">
            <StatusChip status={summary.failed ? STATUS.failed : STATUS.done} />
          </Fact>
        </dl>

        <Waterfall spans={data.spans} selectedSpanId={selectedSpanId} onSelectSpan={setSelectedSpanId} />
      </div>
      {selectedSpan &&
        (isMobile ? (
          <div className="absolute inset-0 z-10 overflow-x-hidden overflow-y-auto bg-(--bg-page)">
            <SpanDetailPanel span={selectedSpan} traceStartMs={summary.startMs} onClose={() => setSelectedSpanId(null)} fullWidth />
          </div>
        ) : (
          <SpanDetailPanel span={selectedSpan} traceStartMs={summary.startMs} onClose={() => setSelectedSpanId(null)} />
        ))}
    </div>
  )
}
