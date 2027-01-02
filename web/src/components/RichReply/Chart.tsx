/** A trend or a set of bars, and the same numbers as a table. No smoothing and no second axis. */
import { useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { ChartReply } from './parse'
import { segmentedItemClass, segmentedTrackClass } from '@/components/ui/segmented-control'
import { LIST, LIST_ITEM, SourcesFold } from './Sources'

/** The first series in the data green, the second in muted ink. */
const INK = ['text-(--accent-green-text)', 'text-(--color-text-muted)'] as const

const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 })
const TICK = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 })
const BIG_TICK = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4, notation: 'compact' })

function formatValue(value: number): string {
  return NUMBER.format(Object.is(value, -0) ? 0 : value)
}

function formatTick(value: number): string {
  return (Math.abs(value) >= 10_000 ? BIG_TICK : TICK).format(Object.is(value, -0) ? 0 : value)
}

/** Round steps around ``values``, lowest first; from zero unless that would flatten the line. */
function ticksFor(values: number[]): number[] {
  let low = Math.min(...values)
  let high = Math.max(...values)
  if (low >= 0 && low <= high / 2) low = 0
  if (high <= 0 && high >= low / 2) high = 0
  if (low === high) {
    const room = Math.abs(low) / 2 || 1
    low -= room
    high += room
  }
  const raw = high / 4 - low / 4
  const scale = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 2.5, 5].find((n) => n * scale >= raw) ?? 10) * scale
  const first = Math.floor(low / step)
  const count = Math.ceil(high / step) - first
  return Array.from({ length: count + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)))
}

function finite(values: (number | null)[]): number[] {
  return values.filter((value): value is number => value != null)
}

type PointProps = {
  data: ChartReply
  selected: number
  onSelect: (index: number) => void
  onKey: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void
  points: RefObject<(HTMLButtonElement | null)[]>
}

function seriesPhrase(data: ChartReply, index: number): string {
  return data.series.map((series) => {
    const value = series.values[index]
    return value == null ? `${series.name} missing` : `${series.name} ${formatValue(value)} ${data.unit}`
  }).join(', ')
}

export function Chart({ data }: { data: ChartReply }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  // A trend opens on its latest point; nothing stands out in a set of bars until it is picked.
  const [selected, setSelected] = useState(data.kind === 'bar' ? -1 : data.labels.length - 1)
  const points = useRef<(HTMLButtonElement | null)[]>([])
  const numbers = data.series.flatMap((series) => finite(series.values))
  const allMissing = numbers.length === 0
  const tableOnly = data.labels.length < 2 || allMissing
  const showChart = !tableOnly && view === 'chart'
  const cited = data.refs?.length ? data.refs.map((index) => data.sources[index - 1]).filter((entry) => entry != null) : data.sources

  const move = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? index + 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? index - 1
      : event.key === 'Home' ? 0
      : event.key === 'End' ? data.labels.length - 1
      : null
    if (next == null) return
    event.preventDefault()
    const clamped = Math.max(0, Math.min(data.labels.length - 1, next))
    setSelected(clamped)
    points.current[clamped]?.focus()
  }

  return (
    <section className="my-6 max-w-full">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3>{data.title}</h3>
          <p className="text-xs text-(--color-text-muted)">{data.unit}</p>
        </div>
        {!tableOnly && (
          <div role="group" aria-label={`View ${data.title}`} className={segmentedTrackClass()}>
            {(['chart', 'table'] as const).map((name) => (
              <button key={name} type="button" className={segmentedItemClass({ active: view === name })} aria-pressed={view === name} onClick={() => setView(name)}>
                {name === 'chart' ? 'Chart' : 'Table'}
              </button>
            ))}
          </div>
        )}
      </div>
      {tableOnly && (
        <p className="text-xs text-(--color-text-muted)">
          {allMissing ? 'Every value is missing, so this is a table.' : 'One value is shown as a table.'}
        </p>
      )}
      <p role="status" className="sr-only">{selected >= 0 && `${data.labels[selected]}: ${seriesPhrase(data, selected)}`}</p>
      {showChart && data.kind === 'line' && <Legend data={data} selected={selected} />}
      {showChart && data.kind === 'line' && <LineChart data={data} selected={selected} onSelect={setSelected} onKey={move} points={points} />}
      {showChart && data.kind === 'bar' && <BarChart data={data} selected={selected} onSelect={setSelected} onKey={move} points={points} />}
      {!showChart && <DataTable data={data} selected={selected} onSelect={setSelected} onKey={move} points={points} />}
      <SourcesFold sources={cited} />
    </section>
  )
}

/** Which line is which, with the chosen point's values; the status line says the same aloud. */
function Legend({ data, selected }: { data: ChartReply; selected: number }) {
  return (
    <div aria-hidden="true" className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      <bdi className="font-semibold">{data.labels[selected]}</bdi>
      {data.series.map((series, index) => {
        const value = series.values[selected]
        return (
          <span key={series.name} className="inline-flex min-w-0 items-center gap-2">
            <span className={`w-4 shrink-0 border-current ${INK[index]} ${index === 0 ? 'border-t-2' : 'border-t-2 border-dashed'}`} />
            <bdi className="text-(--color-text-muted)">{series.name}</bdi>
            <span className="tabular-nums">{value == null ? 'Missing' : formatValue(value)}</span>
          </span>
        )
      })}
    </div>
  )
}

function DataTable({ data, selected, onSelect, onKey, points }: PointProps) {
  return (
    <div className="oa-table-wrap">
      <table>
        <caption className="sr-only">{data.title}, {data.unit}</caption>
        <thead>
          <tr>
            <th scope="col" className="text-left text-xs font-normal text-(--color-text-muted)"> </th>
            {data.series.map((series) => <th key={series.name} scope="col" className="text-left text-xs font-normal text-(--color-text-muted)">{series.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {data.labels.map((label, index) => (
            <tr key={label} aria-selected={selected === index} className={selected === index ? 'bg-(--bg-key)' : undefined}>
              <th scope="row" className="text-left font-normal">
                <button type="button" ref={(node) => { points.current[index] = node }} className="relative touch-hit max-w-full text-left [overflow-wrap:anywhere]"
                  aria-pressed={selected === index} onClick={() => onSelect(index)} onKeyDown={(event) => onKey(index, event)}>
                  <bdi>{label}</bdi>
                </button>
              </th>
              {data.series.map((series) => (
                <td key={series.name}>{series.values[index] == null ? 'Missing' : formatValue(series.values[index])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Room above the highest value, so its dot is not cut. */
const PLOT = 'absolute inset-x-0 top-2 bottom-7'

function LineChart({ data, selected, onSelect, onKey, points }: PointProps) {
  const ticks = ticksFor(data.series.flatMap((series) => finite(series.values)))
  const low = ticks[0]
  const high = ticks[ticks.length - 1]
  const yOf = (value: number) => (1 - (value - low) / (high - low)) * 100
  const xOf = (index: number) => ((index + 0.5) / data.labels.length) * 100
  return (
    <div className="flex h-52 gap-2">
      {/* The scale stays put while a long trend scrolls. */}
      <div aria-hidden="true" className="relative shrink-0 text-right text-meta tabular-nums text-(--color-text-muted)">
        {ticks.map((tick) => <span key={tick} className="invisible block h-0">{formatTick(tick)}</span>)}
        <div className={PLOT}>
          {ticks.map((tick) => <span key={tick} className="absolute right-0 -translate-y-1/2" style={{ top: `${yOf(tick)}%` }}>{formatTick(tick)}</span>)}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
        <div className="relative h-full" style={data.labels.length > 8 ? { minWidth: `${data.labels.length * 44}px` } : undefined}>
          <div className={PLOT}>
            <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {ticks.map((tick) => (
                <line key={tick} x1="0" x2="100" y1={yOf(tick)} y2={yOf(tick)} stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke"
                  className={tick === 0 ? 'text-(--color-border)' : 'text-(--color-border-subtle)'} />
              ))}
              {data.series.map((series, seriesIndex) => (
                <g key={series.name} data-series={series.name} className={INK[seriesIndex]}>
                  {runsOf(series.values).map((run) => {
                    if (run.length < 2) return null
                    const line = run.map((index) => `${xOf(index)},${yOf(series.values[index] as number)}`).join(' ')
                    return (
                      <g key={run[0]}>
                        {seriesIndex === 0 && low <= 0 && high >= 0 && (
                          <polygon fill="currentColor" opacity="0.1" points={`${xOf(run[0])},${yOf(0)} ${line} ${xOf(run[run.length - 1])},${yOf(0)}`} />
                        )}
                        <polyline fill="none" stroke="currentColor" className={seriesIndex === 0 ? '[stroke-width:2]' : '[stroke-width:1.5]'} strokeLinejoin="round" vectorEffect="non-scaling-stroke"
                          strokeDasharray={seriesIndex === 0 ? undefined : '5 4'} data-points={run.join(',')} points={line} />
                      </g>
                    )
                  })}
                </g>
              ))}
            </svg>
          </div>
          <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${data.labels.length}, minmax(0, 1fr))` }}>
            {data.labels.map((label, index) => (
              <button key={label} type="button" ref={(node) => { points.current[index] = node }}
                className="group relative min-w-0 rounded-md focus-visible:-outline-offset-2" aria-pressed={selected === index} aria-label={pointLabel(data, index)}
                onClick={() => onSelect(index)} onKeyDown={(event) => onKey(index, event)}>
                <span aria-hidden="true" className={PLOT}>
                  {selected === index && <span className="absolute inset-y-0 left-1/2 border-l border-dashed border-(--color-border-strong)" />}
                  {/* Drawn here, not in the stretched picture, so they stay round. */}
                  {data.series.map((series, seriesIndex) => {
                    const value = series.values[index]
                    const alone = series.values[index - 1] == null && series.values[index + 1] == null
                    if (value == null || (seriesIndex > 0 && selected !== index && !alone)) return null
                    return (
                      <span key={series.name} style={{ top: `${yOf(value)}%` }}
                        className={`absolute left-1/2 -translate-1/2 rounded-full bg-current ${INK[seriesIndex]} ${selected === index ? 'size-2.5' : 'size-1.5'}`} />
                    )
                  })}
                </span>
                <bdi className="absolute inset-x-0 bottom-0 truncate px-0.5 text-center text-meta text-(--color-text-muted) group-aria-pressed:font-semibold group-aria-pressed:text-(--color-text)">{label}</bdi>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** The unbroken stretches of a series, as indexes: a missing value leaves a gap. */
function runsOf(values: (number | null)[]): number[][] {
  const runs: number[][] = []
  values.forEach((value, index) => {
    if (value == null) return
    if (index > 0 && values[index - 1] != null) runs[runs.length - 1].push(index)
    else runs.push([index])
  })
  return runs
}

function pointLabel(data: ChartReply, index: number): string {
  return `${data.labels[index]}, ${seriesPhrase(data, index)}`
}

function BarChart({ data, selected, onSelect, onKey, points }: PointProps) {
  const values = data.series[0].values
  const below = Math.max(0, ...finite(values).map((value) => -value))
  const above = Math.max(0, ...finite(values))
  const shown = values.map((value) => (value == null ? 'Missing' : formatValue(value)))
  // One value column for every row, so all bars start from the same zero.
  const columns = `minmax(0, 32%) minmax(0, 1fr) ${Math.max(...shown.map((value) => value.length)) + 1}ch`
  return (
    <ul className={LIST}>
      {data.labels.map((label, index) => {
        const value = values[index]
        return (
          <li key={label} className={LIST_ITEM}>
            <button type="button" ref={(node) => { points.current[index] = node }} aria-pressed={selected === index} aria-label={pointLabel(data, index)}
              className="grid min-h-9 w-full items-center gap-3 py-1 text-left text-xs tabular-nums aria-pressed:font-semibold phone:min-h-(--phone-row)"
              style={{ gridTemplateColumns: columns }} onClick={() => onSelect(index)} onKeyDown={(event) => onKey(index, event)}>
              <bdi className="min-w-0 [overflow-wrap:anywhere]">{label}</bdi>
              {/* Each side of zero takes its share of the width, so a unit is as long on both. */}
              <span aria-hidden="true" data-zero="" className="grid h-2.5" style={{ gridTemplateColumns: `${below}fr ${above}fr` }}>
                <span className="flex min-w-0 justify-end">{value != null && value < 0 && <Bar share={-value / below} negative />}</span>
                <span className="flex min-w-0">{value != null && value > 0 && <Bar share={value / above} />}</span>
              </span>
              <span className={`text-right ${selected === index ? '' : 'text-(--color-text-muted)'}`}>{shown[index]}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function Bar({ share, negative = false }: { share: number; negative?: boolean }) {
  return (
    <span data-sign={negative ? 'negative' : 'positive'} style={{ width: `${share * 100}%` }}
      className={`block h-full bg-current ${INK[negative ? 1 : 0]}`} />
  )
}
