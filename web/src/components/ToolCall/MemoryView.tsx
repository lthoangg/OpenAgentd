import { useMemo } from 'react'

import { CopyButton } from '@/components/ui/copy-button'
import { cn } from '@/lib/utils'
import { parsePartialJSON } from './displayText'
import { memoryChange, memoryResultDetail } from './memoryResult'
import { SectionHeader } from './SectionHeader'

interface MemoryViewProps {
  args: string
  result: string | undefined
  controls?: string
  onCollapse: (control: HTMLElement) => void
}

const BOX = 'max-h-48 sm:max-h-72 scroll-y touch-pan-y bg-(--bg-input) py-1 font-mono text-xs leading-relaxed'

function Line({ sign, text }: { sign: '+' | '−'; text: string }) {
  const added = sign === '+'
  return (
    <div className={cn('flex min-w-0', added ? 'bg-(--color-diff-add-bg) text-(--color-diff-add-text)' : 'bg-(--color-diff-del-bg) text-(--color-diff-del-text)')}>
      <span aria-hidden="true" className="w-6 shrink-0 select-none text-center">{sign}</span>
      <span className="sr-only">{added ? 'Added: ' : 'Removed: '}</span>
      <pre className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words pr-3 [overflow-wrap:anywhere]">{text}</pre>
    </div>
  )
}

/**
 * The open `memory` row: what the call changes on its page (lines out and
 * in, the page deleted, or the page a rewrite writes), and a result only
 * when it says more than the closed row (a note, a refusal's reason).
 */
export function MemoryView({ args, result, controls, onCollapse }: MemoryViewProps) {
  const change = useMemo(() => memoryChange(parsePartialJSON(args)), [args])
  const detail = useMemo(() => memoryResultDetail(result), [result])
  return (
    <>
      {change?.kind === 'lines' && (
        <div>
          <SectionHeader
            label={change.action === 'forget' ? 'removes the line holding' : 'change'}
            controls={controls}
            onCollapse={onCollapse}
            action={<CopyButton label="Copy text" text={(change.added.length ? change.added : change.removed).join('\n')} />}
          />
          <div className={BOX}>
            {change.removed.map((text, i) => <Line key={`r${i}`} sign="−" text={text} />)}
            {change.added.map((text, i) => <Line key={`a${i}`} sign="+" text={text} />)}
          </div>
        </div>
      )}
      {change?.kind === 'delete-page' && (
        <div>
          <SectionHeader label="change" controls={controls} onCollapse={onCollapse} />
          <p className="bg-(--color-diff-del-bg) px-3 py-2.5 font-mono text-xs text-(--color-diff-del-text)">Deletes the page</p>
        </div>
      )}
      {change?.kind === 'page' && (
        <div>
          <SectionHeader label="new page" controls={controls} onCollapse={onCollapse} action={<CopyButton label="Copy page" text={change.content} />} />
          <pre className={cn(BOX, 'whitespace-pre-wrap break-words px-3 py-2.5 text-(--color-text)')}>{change.content}</pre>
        </div>
      )}
      {detail && (
        <div>
          <SectionHeader label="result" controls={controls} onCollapse={onCollapse} divided={Boolean(change)} action={<CopyButton label="Copy result" text={result ?? ''} />} />
          <p className="whitespace-pre-wrap break-words bg-(--bg-input) px-3 py-2.5 text-xs leading-relaxed text-(--color-text)">{detail}</p>
        </div>
      )}
    </>
  )
}
