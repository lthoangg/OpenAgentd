/**
 * One settled ```oad-ui block (DESIGN.md → Reading a reply). The answer
 * around it stays prose. A shape this module does not know stays copyable code.
 */
import { useMemo } from 'react'
import { parseReply } from './parse'
import { Sources } from './Sources'
import { Comparison } from './Comparison'
import { Chart } from './Chart'

function ReplySource({ source }: { source: string }) {
  return <pre className="overflow-x-auto whitespace-pre-wrap"><code>{source}</code></pre>
}

export function RichReply({ source }: { source: string }) {
  const parsed = useMemo(() => parseReply(source), [source])
  if (!parsed) return <ReplySource source={source} />
  if (parsed.kind === 'sources') {
    return (
      <section className="my-6 max-w-full">
        <h3 className="mb-2">{parsed.title}</h3>
        <Sources sources={parsed.sources} />
      </section>
    )
  }
  if (parsed.kind === 'compare') return <Comparison key={source} data={parsed} />
  return <Chart key={source} data={parsed} />
}
