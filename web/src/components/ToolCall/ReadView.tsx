import { useMemo, useState } from 'react'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { Collapsible } from '@/components/ui/collapsible'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyButton } from '@/components/ui/copy-button'
import { truncateForDisplay, parsePartialJSON } from './displayText'

interface ReadViewProps {
  args: string
  result?: string
  /** The output is on its way from the server. */
  loading?: boolean
  onCollapse?: () => void
}

const LOADING_LINE_WIDTHS = ['w-3/5', 'w-4/5', 'w-2/5']

function parseArgs(args: string): { path: string } {
  const parsed = parsePartialJSON(args)
  const path = parsed.path
  if (typeof path === 'string' && path.trim()) {
    return { path: path.trim() }
  }
  return { path: 'file' }
}

// The folder rules the agent appends to a read's result are for the model;
// the server strips them before the client sees a result (the row's own
// record says what was appended). The view hides nothing, so a file whose
// content itself carries the marker is shown in full.
function parseReadResult(result?: string): { label: string; body: string; startLine: number } {
  if (!result) return { label: '', body: '', startLine: 1 }
  const match = result.match(/^\[(\d+)-(\d+)\/(\d+)\]\n([\s\S]*)$/)
  if (!match) return { label: '', body: truncateForDisplay(result), startLine: 1 }
  return {
    label: `Lines ${match[1]}-${match[2]} of ${match[3]}`,
    body: truncateForDisplay(match[4]),
    startLine: Number(match[1]),
  }
}

export function ReadView({ args, result, loading = false, onCollapse }: ReadViewProps) {
  const [expanded, setExpanded] = useState(true)
  const { path } = useMemo(() => parseArgs(args), [args])
  const { label, body, startLine } = useMemo(() => parseReadResult(result), [result])
  const lines = useMemo(() => {
    const normalized = body.replace(/\r\n/g, '\n')
    const values = normalized.split('\n')
    if (values.length > 1 && values.at(-1) === '') values.pop()
    return values.length > 0 ? values : ['']
  }, [body])

  const handleCollapse = () => {
    if (onCollapse) {
      onCollapse()
      return
    }
    setExpanded(false)
  }

  return (
    <div className="flex flex-col overflow-hidden">
      <div className="flex w-full items-center border-b border-(--color-border) pr-2 font-mono text-xs text-(--color-text)">
        <button
          type="button"
          onClick={handleCollapse}
          className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left transition-colors hover:text-(--color-text) pointer-coarse:min-h-9"
          aria-expanded={expanded}
          aria-label="Collapse read result"
        >
          <MiddleCut text={path} />
        </button>
        <span className="shrink-0 px-1 font-sans text-meta font-normal tabular-nums text-(--color-text-muted)">
          {loading ? <Skeleton role="status" aria-label="Loading lines" tone="filled" className="inline-block h-3 w-16 align-middle" /> : label}
        </span>
        <CopyButton label="Copy read result" text={body} />
      </div>

      <Collapsible open={expanded}>
        {/* The height cap lives on the scroll body, not the card: Collapsible's
         * grid grows to its content, so a cap on the card only clipped the
         * body and its scrollbar never engaged. 48/72 = the card's former
         * 56/80 minus the header bar. */}
        <div className="max-h-48 sm:max-h-72 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y bg-(--bg-page) font-mono text-xs leading-relaxed">
          <div className="min-w-0">
            {loading && !result ? (
              // DESIGN.md → Rulebook 10: the lines on their way show as a skeleton, not an empty line 1.
              <div aria-hidden="true" className="flex flex-col gap-2 px-3 py-2">
                {LOADING_LINE_WIDTHS.map((width) => <Skeleton key={width} className={`h-3 ${width}`} />)}
              </div>
            ) : lines.map((line, idx) => (
              <div key={idx} className="flex items-stretch text-(--color-text)">
                <div className="sticky left-0 z-1 flex shrink-0 select-none border-r border-(--color-border)/40 bg-(--bg-page) text-right text-xs md:text-meta text-(--color-text-muted)">
                  <span className="w-9 py-0.5 pr-2">{startLine + idx}</span>
                </div>
                <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words px-2 py-0.5 [overflow-wrap:anywhere]">{line || ' '}</pre>
              </div>
            ))}
          </div>
        </div>
      </Collapsible>
    </div>
  )
}
