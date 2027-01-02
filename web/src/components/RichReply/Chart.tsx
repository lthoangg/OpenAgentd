/** A trend or a set of bars, and the same numbers as a table. No smoothing and no second axis. */
import { useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { ChartReply } from './parse'
import { Sources } from './Sources'

const CONTROL = 'inline-flex items-center rounded-full px-2 text-xs min-h-8 max-md:min-h-11 text-(--color-text-muted) aria-pressed:bg-(--bg-key) aria-pressed:text-(--color-text)'

function formatValue(value: number): string {
  return Object.is(value, -0) ? '0' : String(value)
}

function finite(values: (number | null)[]): number[] {
  return values.filter((value): value is number => value != null)
}

export function Chart({ data }: { data: ChartReply }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const [selected, setSelected] = useState(0)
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

  const readout = data.series.map((series) => {
    const value = series.values[selected]
    return value == null ? `${series.name} missing` : `${series.name} ${formatValue(value)} ${data.unit}`
  }).join(', ')

  return (
    <section className="my-3 max-w-full">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="m-0">{data.title}</h3>
        {!tableOnly && (
          <div role="group" aria-label={`View ${data.title}`} className="flex gap-1">
            <button type="button" className={CONTROL} aria-pressed={view === 'chart'} onClick={() => setView('chart')}>Chart</button>
            <button type="button" className={CONTROL} aria-pressed={view === 'table'} onClick={() => setView('table')}>Table</button>
          </div>
        )}
      </div>
      <p className="text-xs text-(--color-text-muted)">{data.unit}</p>
      {tableOnly && (
        <p className="text-xs text-(--color-text-muted)">
          {allMissing ? 'Every value is missing, so this is a table.' : 'One value is shown as a table.'}
        </p>
      )}
      <p role="status" className="text-sm">{data.labels[selected]}: {readout}</p>
      {showChart && data.kind === 'line' && <LineChart data={data} selected={selected} onSelect={setSelected} onKey={move} points={points} />}
      {showChart && data.kind === 'bar' && <BarChart data={data} selected={selected} onSelect={setSelected} onKey={move} points={points} />}
      {!showChart && <DataTable data={data} selected={selected} onSelect={setSelected} onKey={move} points={points} />}
      {cited.length > 0 && <Sources sources={cited} />}
    </section>
  )
}

function DataTable({ data, selected, onSelect, onKey, points }: {
  data: ChartReply
  selected: number
  onSelect: (index: number) => void
  onKey: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void
  points: RefObject<(HTMLButtonElement | null)[]>
}) {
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
                <button type="button" ref={(node) => { points.current[index] = node }} className="max-w-full text-left [overflow-wrap:anywhere] min-h-8 max-md:min-h-11"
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

function LineChart({ data, selected, onSelect, onKey, points }: {
  data: ChartReply
  selected: number
  onSelect: (index: number) => void
  onKey: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void
  points: RefObject<(HTMLButtonElement | null)[]>
}) {
  const values = data.series.flatMap((series) => finite(series.values))
  const min = Math.min(...values)
  const max = Math.max(...values)
  const yOf = (value: number) => (max === min ? 50 : 8 + (1 - (value - min) / (max - min)) * 84)
  const xOf = (index: number) => ((index + 0.5) / data.labels.length) * 100
  return (
    <div className="overflow-x-auto">
      <div className="relative h-40" style={data.labels.length > 8 ? { minWidth: `${data.labels.length * 44}px` } : undefined}>
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {min < 0 && max > 0 && <line x1="0" x2="100" y1={yOf(0)} y2={yOf(0)} stroke="currentColor" strokeWidth="0.4" className="text-(--color-border-subtle)" vectorEffect="non-scaling-stroke" />}
          {data.series.map((series, seriesIndex) => {
            const runs: { index: number; value: number }[][] = []
            let run: { index: number; value: number }[] = []
            series.values.forEach((value, index) => {
              if (value == null) { if (run.length) runs.push(run); run = [] }
              else run.push({ index, value })
            })
            if (run.length) runs.push(run)
            return (
              <g key={series.name} data-series={series.name} className={seriesIndex === 0 ? 'text-(--color-text)' : 'text-(--color-text-muted)'}>
                {runs.map((part) => part.length >= 2 ? (
                  <polyline key={part[0].index} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke"
                    strokeDasharray={seriesIndex === 0 ? undefined : '4 3'} data-points={part.map((point) => point.index).join(',')}
                    points={part.map((point) => `${xOf(point.index)},${yOf(point.value)}`).join(' ')} />
                ) : null)}
                {series.values.map((value, index) => value == null ? null : (
                  <circle key={index} cx={xOf(index)} cy={yOf(value)} r={selected === index ? 1.8 : 1} fill="currentColor" />
                ))}
              </g>
            )
          })}
        </svg>
        <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${data.labels.length}, minmax(0, 1fr))` }}>
          {data.labels.map((label, index) => (
            <button key={label} type="button" ref={(node) => { points.current[index] = node }}
              className="min-h-11 min-w-0" aria-pressed={selected === index} aria-label={pointLabel(data, index)}
              onClick={() => onSelect(index)} onKeyDown={(event) => onKey(index, event)} />
          ))}
        </div>
      </div>
    </div>
  )
}

function pointLabel(data: ChartReply, index: number): string {
  const parts = data.series.map((series) => {
    const value = series.values[index]
    return value == null ? `${series.name} missing` : `${series.name} ${formatValue(value)} ${data.unit}`
  })
  return `${data.labels[index]}, ${parts.join(', ')}`
}

function BarChart({ data, selected, onSelect, onKey, points }: {
  data: ChartReply
  selected: number
  onSelect: (index: number) => void
  onKey: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void
  points: RefObject<(HTMLButtonElement | null)[]>
}) {
  const values = finite(data.series[0].values)
  const min = values.length ? Math.min(...values) : 0
  const max = values.length ? Math.max(...values) : 0
  const maxAbs = Math.max(Math.abs(min), Math.abs(max), 1)
  const mixed = min < 0 && max > 0
  const negativeOnly = max <= 0 && min < 0
  const width = (value: number) => `${(Math.abs(value) / maxAbs) * 100}%`
  return (
    <ul className="m-0 list-none border-t border-(--color-border-subtle) p-0">
      {data.labels.map((label, index) => {
        const value = data.series[0].values[index]
        const bar = value == null || value === 0 ? null : (
          <span data-sign={value < 0 ? 'negative' : 'positive'} style={{ width: width(value) }}
            className={`block h-2 ${value < 0 ? 'bg-(--color-text-muted)' : 'bg-(--color-text)'}`} />
        )
        return (
          <li key={label} className="border-b border-(--color-border-subtle)">
            <button type="button" ref={(node) => { points.current[index] = node }} aria-pressed={selected === index} aria-label={pointLabel(data, index)}
              className="grid w-full grid-cols-[minmax(0,40%)_minmax(0,1fr)_auto] items-center gap-2 py-1 text-left min-h-8 aria-pressed:bg-(--bg-key) max-md:min-h-11"
              onClick={() => onSelect(index)} onKeyDown={(event) => onKey(index, event)}>
              <bdi className="min-w-0 text-sm [overflow-wrap:anywhere]">{label}</bdi>
              <span aria-hidden="true" data-zero="" className={mixed ? 'grid grid-cols-2' : negativeOnly ? 'flex justify-end border-r border-(--color-border-subtle)' : 'border-l border-(--color-border-subtle)'}>
                {mixed ? (
                  <>
                    <span className="flex justify-end border-r border-(--color-border-subtle)">{value != null && value < 0 ? bar : null}</span>
                    <span className="flex">{value != null && value > 0 ? bar : null}</span>
                  </>
                ) : bar}
              </span>
              <span className="text-xs tabular-nums text-(--color-text-muted)">{value == null ? 'Missing' : formatValue(value)}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
