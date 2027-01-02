/** One shortlist: filter it, open a reason, or compare two of the rows that match. */
import { useId, useState } from 'react'
import type { CompareReply, Fact } from './parse'
import { SourceAnchor } from './Sources'

const CONTROL = 'inline-flex items-center rounded-full px-2 text-xs min-h-8 max-md:min-h-11 text-(--color-text-muted) aria-pressed:bg-(--bg-key) aria-pressed:text-(--color-text) disabled:opacity-60'

function visibleIndexes(data: CompareReply, filter: number): number[] {
  return data.items.flatMap((item, index) => (filter === 0 || item.matches.includes(filter) ? [index] : []))
}

function FactValue({ fact, sources }: { fact: Fact | null; sources: CompareReply['sources'] }) {
  if (!fact) return <span>Unknown</span>
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <bdi>{fact.text}</bdi>
      {fact.refs?.map((ref) => {
        const source = sources[ref - 1]
        if (!source) return null
        let host = ''
        try { host = new URL(source.url).hostname } catch { host = '' }
        return (
          <SourceAnchor key={ref} url={source.url}>
            <bdi>{source.title}</bdi>
            {host && <span aria-hidden="true"> · {host}</span>}
          </SourceAnchor>
        )
      })}
    </span>
  )
}

export function Comparison({ data }: { data: CompareReply }) {
  const reasonId = useId()
  const [filter, setFilter] = useState(0)
  const [comparing, setComparing] = useState(false)
  const [pair, setPair] = useState<[number, number] | null>(null)
  const visible = visibleIndexes(data, filter)
  const pairOk = pair !== null && pair[0] !== pair[1] && visible.includes(pair[0]) && visible.includes(pair[1])
  // A filter must not keep a column that it hid.
  if (comparing && !pairOk) {
    setComparing(false)
    setPair(null)
  }
  const showCompare = comparing && pairOk
  const reason = visible.length === 0 ? 'No matches. Choose All to compare.' : visible.length === 1 ? 'Only one match. Choose All to compare two.' : null

  const choose = (side: 0 | 1, next: number) => {
    if (!pair) return
    setPair(side === 0 ? [next, pair[1]] : [pair[0], next])
  }

  return (
    <section className="my-3 max-w-full">
      <h3>{data.title}</h3>
      <div className="mb-2 flex flex-wrap items-center gap-1">
        {data.filters.length > 0 && (
          <div role="group" aria-label={`${data.title} filters`} className="flex flex-wrap gap-1">
            <button type="button" className={CONTROL} aria-pressed={filter === 0} onClick={() => setFilter(0)}>All</button>
            {data.filters.map((label, index) => (
              <button key={label} type="button" className={CONTROL} aria-pressed={filter === index + 1} onClick={() => setFilter(index + 1)}>{label}</button>
            ))}
          </div>
        )}
        <button type="button" className={CONTROL} aria-pressed={showCompare} disabled={visible.length < 2} aria-describedby={reason ? reasonId : undefined}
          onClick={() => {
            if (showCompare) { setComparing(false); return }
            if (visible.length < 2) return
            setPair([visible[0], visible[1]])
            setComparing(true)
          }}>
          Compare
        </button>
      </div>
      <p role="status" className="text-xs text-(--color-text-muted)">
        {visible.length === data.items.length ? `${data.items.length} options` : `${visible.length} of ${data.items.length} match`}
      </p>
      {reason && <p id={reasonId} className="text-xs text-(--color-text-muted)">{reason}</p>}
      {showCompare && pair ? (
        <div className="oa-table-wrap">
          <table>
            <caption className="sr-only">{data.title}</caption>
            <thead>
              <tr>
                <th scope="col">Field</th>
                {[0, 1].map((side) => {
                  const index = pair[side]
                  const other = pair[side === 0 ? 1 : 0]
                  return (
                    <th key={side} scope="col">
                      {visible.length > 2 ? (
                        <select aria-label={side === 0 ? 'First option' : 'Second option'}
                          className={"max-w-full bg-transparent text-sm max-md:min-h-11" /* ui-lint-ignore small-input-font: index.css sets select to 16px on a coarse iOS pointer, and the unset 16px type step builds nothing */}
                          value={index} onChange={(event) => choose(side as 0 | 1, Number(event.target.value))}>
                          {visible.map((option) => (
                            <option key={option} value={option} disabled={option === other}>{data.items[option].name}</option>
                          ))}
                        </select>
                      ) : <bdi>{data.items[index].name}</bdi>}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {data.fields.map((field, fieldIndex) => (
                <tr key={field}>
                  <th scope="row" className="text-left text-xs font-normal text-(--color-text-muted)">{field}</th>
                  <td><FactValue fact={data.items[pair[0]].facts[fieldIndex]} sources={data.sources} /></td>
                  <td><FactValue fact={data.items[pair[1]].facts[fieldIndex]} sources={data.sources} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="m-0 list-none border-t border-(--color-border-subtle) p-0">
          {visible.map((index) => {
            const item = data.items[index]
            return (
              <li key={item.name} className="border-b border-(--color-border-subtle)">
                <details>
                  <summary className="flex min-h-8 cursor-pointer flex-col justify-center py-1 max-md:min-h-11">
                    <bdi className="text-sm">{item.name}</bdi>
                    <span className="text-xs text-(--color-text-muted)">{item.reason}</span>
                  </summary>
                  <dl className="pb-2">
                    {data.fields.map((field, fieldIndex) => (
                      <div key={field} className="grid grid-cols-[minmax(0,34%)_minmax(0,1fr)] gap-2 py-1 text-sm">
                        <dt className="text-xs text-(--color-text-muted)">{field}</dt>
                        <dd className="m-0 [overflow-wrap:anywhere]"><FactValue fact={item.facts[fieldIndex]} sources={data.sources} /></dd>
                      </div>
                    ))}
                  </dl>
                </details>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
