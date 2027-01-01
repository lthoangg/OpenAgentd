/**
 * Per-day activity, folded into the spend tile: spend or turns as a bar
 * series over the selected window; turns alone when nothing was spent.
 * Failed turns stack at the base of each turns bar in the error tone. Days
 * with no activity keep their slot so gaps read as gaps.
 */
import { useRef, useState, type KeyboardEvent } from 'react'
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatCompact, formatSpend } from '@/utils/telemetryFormat'
import type { DayPoint } from './model'

type Metric = 'spend' | 'turns'

const METRIC_OPTIONS: readonly SegmentedOption<Metric>[] = [
  { value: 'spend', label: 'Spend' },
  { value: 'turns', label: 'Turns' },
]

const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

function dayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? day : dayFmt.format(date)
}

function barLabel(point: DayPoint): string {
  const failed = point.failed > 0 ? `, ${point.failed} failed` : ''
  return `${dayLabel(point.day)}: ${formatSpend(point.cost)}, ${point.turns} ${point.turns === 1 ? 'turn' : 'turns'}${failed}`
}

export function ActivityChart({ points, hasCost }: { points: DayPoint[]; hasCost: boolean }) {
  const [chosen, setChosen] = useState<Metric>('spend')
  // Nothing was spent (or an older backend reports no per-day cost): the turns are what there is to draw.
  const spent = hasCost && points.some((p) => p.cost > 0)
  const metric: Metric = spent ? chosen : 'turns'
  const value = (p: DayPoint) => (metric === 'spend' ? p.cost : p.turns)
  const max = Math.max(0, ...points.map(value))
  const fmt = (v: number) => (metric === 'spend' ? formatSpend(v) : `${formatCompact(v)} ${v === 1 ? 'turn' : 'turns'}`)
  const peakPoint = max > 0 ? points.find((p) => value(p) === max) : undefined
  // Tapping a bar shows its numbers under the chart: touch has no hover.
  const [picked, setPicked] = useState<string | null>(null)
  const pickedPoint = picked === null ? undefined : points.find((p) => p.day === picked)
  const mid = points.length > 2 ? points[Math.floor((points.length - 1) / 2)] : undefined
  // Roving tab stop: the chart is one Tab stop (a 90-day range would
  // otherwise add 90); arrow keys walk the days and focus shows the tooltip.
  const listRef = useRef<HTMLDivElement>(null)
  const [focusDay, setFocusDay] = useState<string | null>(null)
  const focusFound = focusDay === null ? -1 : points.findIndex((p) => p.day === focusDay)
  const focusIndex = focusFound >= 0 ? focusFound : points.length - 1
  const moveFocus = (index: number) => {
    const next = Math.min(points.length - 1, Math.max(0, index))
    if (!points[next]) return
    setFocusDay(points[next].day)
    listRef.current?.querySelectorAll<HTMLElement>('button')[next]?.focus()
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = { ArrowLeft: focusIndex - 1, ArrowRight: focusIndex + 1, Home: 0, End: points.length - 1 }[event.key]
    if (target === undefined) return
    event.preventDefault()
    moveFocus(target)
  }

  return (
    // Inside the spend tile (``SpendTile``), under its numbers.
    <div className="border-t border-(--color-border-subtle)">
      <div className="flex items-center justify-between gap-2 px-3 py-1 text-xs text-(--color-text-muted)">
        <span>{metric === 'spend' ? 'Spend per day' : 'Turns per day'}</span>
        {spent && (
          <SegmentedControl
            label="Chart metric"
            size="sm"
            value={metric}
            onChange={setChosen}
            options={METRIC_OPTIONS}
          />
        )}
      </div>
      <div className="px-3 pt-2 pb-2">
        <div className="mb-1 flex items-baseline justify-between text-meta text-(--color-text-muted)">
          <span>
            {peakPoint ? (
              <>
                Busiest day: <span className="font-mono text-(--color-text-muted)">{fmt(max)}</span> on {dayLabel(peakPoint.day)}
              </>
            ) : (
              'No activity in this range'
            )}
          </span>
          {metric === 'turns' && points.some((p) => p.failed > 0) && (
            <span className="flex items-center gap-1">
              <span aria-hidden="true" className="h-2 w-2 rounded-xs bg-(--color-error)" />
              Failed
            </span>
          )}
        </div>
        <div className="flex gap-2">
        <div aria-hidden="true" className="flex h-28 w-12 shrink-0 flex-col justify-between text-right font-mono text-meta text-(--color-text-muted)">
          <span>{metric === 'spend' ? formatSpend(max) : formatCompact(max)}</span>
          <span>{metric === 'spend' ? '$0' : '0'}</span>
        </div>
        <div
          ref={listRef}
          role="group"
          aria-label={metric === 'spend' ? 'Spend per day' : 'Turns per day'}
          className="flex h-28 min-w-0 flex-1 items-end gap-px border-b border-(--color-border-subtle)"
          onKeyDown={handleKeyDown}
        >
          {points.map((point, index) => {
            const v = value(point)
            const height = max > 0 && v > 0 ? Math.max(2, (v / max) * 100) : 0
            const failedShare = metric === 'turns' && point.turns > 0 ? (point.failed / point.turns) * 100 : 0
            return (
              <Tooltip key={point.day} className="flex h-full min-w-0 flex-1 items-end">
                <TooltipTrigger
                  className="flex h-full min-w-0 flex-1 items-end"
                  render={
                    <button
                      type="button"
                      aria-pressed={picked === point.day}
                      aria-label={barLabel(point)}
                      tabIndex={index === focusIndex ? 0 : -1}
                      onFocus={() => setFocusDay(point.day)}
                      onClick={() => setPicked((d) => (d === point.day ? null : point.day))}
                      className="group flex h-full min-w-0 flex-1 items-end rounded-t-xs"
                    >
                      <span
                        className="flex w-full flex-col-reverse overflow-hidden rounded-t-xs bg-(--color-text-muted) transition-colors duration-(--motion-instant) group-hover:bg-(--color-accent) group-focus-visible:bg-(--color-accent)"
                        style={{ height: `${height}%` }}
                      >
                        {failedShare > 0 && <span className="w-full bg-(--color-error)" style={{ height: `${failedShare}%` }} />}
                      </span>
                    </button>
                  }
                />
                <TooltipContent>{barLabel(point)}</TooltipContent>
              </Tooltip>
            )
          })}
        </div>
        </div>
        {points.length > 0 && (
          <div className="mt-1 ml-14 flex justify-between font-mono text-meta text-(--color-text-muted)">
            <span>{dayLabel(points[0].day)}</span>
            {mid && <span>{dayLabel(mid.day)}</span>}
            {points.length > 1 && <span>{dayLabel(points[points.length - 1].day)}</span>}
          </div>
        )}
        <p className="mt-2 flex justify-between gap-2 text-meta text-(--color-text-muted)" aria-live="polite">
          <span className="text-(--color-text-muted)">{pickedPoint ? barLabel(pickedPoint) : spent ? 'Select a bar for its numbers.' : null}</span>
          <span>Days in UTC</span>
        </p>
      </div>
    </div>
  )
}
