/** One shortlist: filter it, open a reason, or compare two of the rows that match. */
import { useId, useState } from 'react'
import type { CompareReply, Fact } from './parse'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CHEVRON, LIST, LIST_ITEM, ROW, SourceAnchor, SourcesFold } from './Sources'

const FILTER = 'inline-flex h-8 items-center rounded-full px-3 text-xs text-(--color-text-muted) transition-colors duration-(--motion-instant) hover:text-(--color-text) aria-pressed:bg-(--bg-key) aria-pressed:text-(--color-text) phone:h-(--phone-row)'

function visibleIndexes(data: CompareReply, filter: number): number[] {
  return data.items.flatMap((item, index) => (filter === 0 || item.matches.includes(filter) ? [index] : []))
}

function FactValue({ fact, sources }: { fact: Fact | null; sources: CompareReply['sources'] }) {
  if (!fact) return <span className="text-(--color-text-muted)">Unknown</span>
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      <bdi>{fact.text}</bdi>
      {fact.refs?.map((ref) => {
        const source = sources[ref - 1]
        if (!source) return null
        // The site is enough beside the fact; its title is the link's name.
        return (
          <SourceAnchor key={ref} url={source.url} className="text-meta text-(--color-text-muted)!">
            <span className="sr-only">{source.title}</span>
            <span aria-hidden="true" title={source.title}>{new URL(source.url).hostname}</span>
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
    <section className="my-6 max-w-full">
      <h3>{data.title}</h3>
      <div className="mt-2 mb-2 flex flex-wrap items-center gap-2">
        {data.filters.length > 0 && (
          <div role="group" aria-label={`${data.title} filters`} className="flex flex-wrap">
            <button type="button" className={FILTER} aria-pressed={filter === 0} onClick={() => setFilter(0)}>All</button>
            {data.filters.map((label, index) => (
              <button key={label} type="button" className={FILTER} aria-pressed={filter === index + 1} onClick={() => setFilter(index + 1)}>{label}</button>
            ))}
          </div>
        )}
        <Button type="button" variant="secondary" className="ml-auto" disabled={visible.length < 2} aria-describedby={reason ? reasonId : undefined}
          onClick={() => {
            if (showCompare) { setComparing(false); return }
            if (visible.length < 2) return
            setPair([visible[0], visible[1]])
            setComparing(true)
          }}>
          {showCompare ? 'List' : 'Compare'}
        </Button>
      </div>
      <p role="status" className="sr-only">
        {visible.length === data.items.length ? `${data.items.length} options` : `${visible.length} of ${data.items.length} match`}
      </p>
      {reason && <p id={reasonId} className="mb-2 text-xs text-(--color-text-muted)">{reason}</p>}
      {showCompare && pair ? (
        <div className="oa-table-wrap">
          <table className="table-fixed">
            <caption className="sr-only">{data.title}</caption>
            <thead>
              <tr>
                <th scope="col" className="w-[24%]"><span className="sr-only">Field</span></th>
                {[0, 1].map((side) => {
                  const index = pair[side]
                  const other = pair[side === 0 ? 1 : 0]
                  return (
                    <th key={side} scope="col">
                      {visible.length > 2 ? (
                        <select aria-label={side === 0 ? 'First option' : 'Second option'}
                          className={"-ml-1 w-full truncate bg-transparent text-sm font-semibold text-(--color-text) phone:min-h-(--phone-row)" /* ui-lint-ignore small-input-font: index.css sets select to 16px on a coarse iOS pointer, and the unset 16px type step builds nothing */}
                          value={index} onChange={(event) => choose(side as 0 | 1, Number(event.target.value))}>
                          {visible.map((option) => (
                            <option key={option} value={option} disabled={option === other}>{data.items[option].name}</option>
                          ))}
                        </select>
                      ) : <bdi className="text-sm font-semibold text-(--color-text)">{data.items[index].name}</bdi>}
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
        <ul className={LIST}>
          {visible.map((index) => {
            const item = data.items[index]
            return (
              <li key={item.name} className={LIST_ITEM}>
                <details className="group">
                  <summary className={ROW}>
                    <span className="min-w-0 flex-1">
                      <bdi className="block text-sm font-semibold">{item.name}</bdi>
                      <span className="block text-xs text-(--color-text-muted)">{item.reason}</span>
                    </span>
                    {/* The first field is the one that decides, so it shows before the row opens. */}
                    {item.facts[0] && <bdi className="max-w-[38%] text-right text-xs group-open:hidden">{item.facts[0].text}</bdi>}
                    <ChevronRight size={12} aria-hidden="true" className={`${CHEVRON} group-open:rotate-90`} />
                  </summary>
                  <dl className="pb-3">
                    {data.fields.map((field, fieldIndex) => (
                      <div key={field} className="grid grid-cols-[minmax(0,24%)_minmax(0,1fr)] items-baseline gap-3 py-1 text-sm">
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
      <SourcesFold sources={data.sources} />
    </section>
  )
}
