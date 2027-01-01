/**
 * Headline strip: the numbers a user checks first. Spend, turns (and how
 * many failed), turn duration, time to first token, output speed, token
 * volume, and the cache hit rate (the main cost lever).
 *
 * Every tile has the same shape (DESIGN.md → Copy, "technical but
 * legible"): a label, with a dotted underline only when it needs a
 * definition (an estimate, a cache, a speed measured after the first token;
 * "Turn duration" and "Time to first token" say what they are); the main number with its percentile key and a muted unit; and
 * one detail line of named pairs (`p95 35s`, `in 1.5M`). Industry terms
 * stay; nothing is a bare number.
 */
import type { ReactNode } from 'react'

import { Term, TERMS } from '@/components/ui/term'
import { cn } from '@/lib/utils'
import { Stat, StatGrid } from '@/components/ui/stat'
import { formatCompact, formatMs, formatPercent, formatSpend, formatTps } from '@/utils/telemetryFormat'
import type { Headline } from './model'

/** "21 tok/s" → ["21", "tok/s"]; "10s" stays whole. */
function splitUnit(text: string): [string, string | null] {
  const i = text.indexOf(' ')
  return i === -1 ? [text, null] : [text.slice(0, i), text.slice(i + 1)]
}

/** A named pair on the detail line: muted key, then the value. A key in words ("slowest 5%") is in the UI font. */
function Pair({ k, words = false, children }: { k: string; words?: boolean; children: ReactNode }) {
  return (
    <span className="whitespace-nowrap">
      <span className={cn(!words && 'font-mono', 'text-(--color-text-muted)')}>{k}</span>{' '}
      <span className="font-mono text-(--color-text-muted)">{children}</span>
    </span>
  )
}

function OverviewStat({
  label,
  definition,
  value,
  valueKey,
  detail,
  detailTone = 'muted',
}: {
  label: string
  /** Definition shown on hover; makes the label a dotted-underline term. */
  definition?: ReactNode
  value: string
  /** Percentile key written before the number ("p50"). */
  valueKey?: string
  detail: ReactNode
  detailTone?: 'muted' | 'error'
}) {
  const [number, unit] = splitUnit(value)
  return (
    <Stat label={definition ? <Term definition={definition}>{label}</Term> : label} detail={detail} detailTone={detailTone}>
      <span className="flex min-h-7 min-w-0 items-baseline gap-1 font-mono tabular-nums">
        {valueKey && number && <span className="text-meta text-(--color-text-muted)">{valueKey}</span>}
        <span className="text-stat font-semibold">{number}</span>
        {unit && <span className="text-xs text-(--color-text-muted)">{unit}</span>}
      </span>
    </Stat>
  )
}


const RANGE_NAMES: Record<number, string> = { 1: '24 hours', 7: '7 days', 30: '30 days', 90: '90 days' }

/**
 * Spend first and on its own (gallery page 8): the estimate for the range,
 * what the last 24 hours cost (the old status bar's number), the part agent
 * sessions spent, and the per-day bars under it. Nothing spent (a model on
 * this computer) is said once.
 */
export function SpendTile({ data, days, spend24h, chart }: { data: Headline; days: number; spend24h?: number; chart?: ReactNode }) {
  const free = data.turns > 0 && data.spend === 0
  return (
    <section aria-label="Spend" className="overflow-hidden rounded-surface border border-(--color-border-subtle) bg-(--bg-card)">
      <div className="flex flex-col gap-0.5 px-3 py-2">
        <p className="text-meta text-(--color-text-muted)">
          <Term definition={TERMS.spendEstimate}>{`Spend (est.), ${RANGE_NAMES[days] ?? `${days} days`}`}</Term>
        </p>
        {free
          ? <p className="text-sm font-semibold text-(--color-text)">No spend</p>
          : <p className="font-mono text-stat font-semibold tabular-nums text-(--color-text)">{formatSpend(data.spend)}</p>}
        {/* One fact per line: side by side the two amounts read as one. */}
        {!free && days > 1 && spend24h !== undefined && (
          <p className="text-meta leading-snug text-(--color-text-muted)">{`${formatSpend(spend24h)} in the last 24 hours`}</p>
        )}
        {!free && (
          <p className="text-meta leading-snug text-(--color-text-muted)">
            {data.turns > 0 ? `${formatSpend(data.spendPerTurn)} per turn` : 'No turns in this range'}
          </p>
        )}
        {data.agentSpend > 0 && data.spend > 0 && (
          <p className="text-meta leading-snug text-(--color-text-muted)">
            {`${formatSpend(data.agentSpend)} by agents (${formatPercent((data.agentSpend / data.spend) * 100)})`}
          </p>
        )}
      </div>
      {chart}
    </section>
  )
}

export function OverviewStats({ data, onShowFailed }: { data: Headline; onShowFailed?: () => void }) {
  const failedShare = data.turns > 0 ? (data.failedTurns / data.turns) * 100 : 0
  const totalTokens = data.inputTokens + data.outputTokens
  const failedText = `${formatCompact(data.failedTurns)} failed, ${formatPercent(failedShare)}`
  return (
    <StatGrid aria-label="Overview" className="grid-cols-2 @lg:grid-cols-3 @4xl:grid-cols-6">
      <OverviewStat
        label="Turns"
        value={formatCompact(data.turns)}
        detail={
          data.failedTurns === 0 ? null : onShowFailed ? (
            <button
              type="button"
              onClick={onShowFailed}
              title="Show only failed turns"
              className="touch-hit relative rounded-xs underline decoration-dotted underline-offset-2 hover:decoration-solid"
            >
              {failedText}
            </button>
          ) : (
            failedText
          )
        }
        detailTone={data.failedTurns > 0 ? 'error' : 'muted'}
      />
      <OverviewStat
        label="Turn duration"
        valueKey="p50"
        value={formatMs(data.turnP50)}
        detail={data.turnP50 > 0 && <Pair k="p95">{formatMs(data.turnP95)}</Pair>}
      />
      <OverviewStat
        label="Time to first token"
        valueKey="p50"
        value={formatMs(data.ttftP50)}
        detail={data.ttftP50 > 0 ? <Pair k="p95">{formatMs(data.ttftP95)}</Pair> : 'Not measured in this range'}
      />
      <OverviewStat
        label="Output speed"
        definition={<><b className="font-semibold">Output speed.</b> {TERMS.tokPerSec}</>}
        valueKey="p50"
        value={formatTps(data.tpsP50)}
        detail={data.tpsP50 > 0 ? <Pair k="slowest 5%" words>{formatTps(data.tpsP5)}</Pair> : 'Not measured in this range'}
      />
      <OverviewStat
        label="Tokens"
        value={formatCompact(totalTokens)}
        detail={
          <>
            <Pair k="in">{formatCompact(data.inputTokens)}</Pair>
            <Pair k="out">{formatCompact(data.outputTokens)}</Pair>
          </>
        }
      />
      <OverviewStat
        label="Cache hit"
        definition={TERMS.cacheHit}
        value={formatPercent(data.cachePercent)}
        detail={<span className="font-mono text-(--color-text-muted)">{formatCompact(data.cachedTokens)} / {formatCompact(data.inputTokens)} in</span>}
      />
    </StatGrid>
  )
}
