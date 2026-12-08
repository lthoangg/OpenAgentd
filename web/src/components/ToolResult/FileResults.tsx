/**
 * The file `read` returned, with its line range as quiet metadata.
 */

import { FileText } from 'lucide-react'
import { truncateForDisplay } from '../ToolCall/displayText'


export function FileReadResult({ result }: { result: string }) {
  // Detect the optional "[start-end/total]" header emitted by read when a
  // range was requested. Promote it to quiet metadata so the code block shows
  // only the actual file content.
  const match = result.match(/^\[(\d+)-(\d+)\/(\d+)\]\n([\s\S]*)$/)
  const rangeLabel = match ? `Lines ${match[1]}-${match[2]} of ${match[3]}` : ''
  const body = truncateForDisplay(match ? match[4] : result)

  return (
    <div className="min-w-0 overflow-hidden rounded-control border border-(--color-border) bg-(--bg-input)">
      <div className="flex min-h-8 items-center gap-2 border-b border-(--color-border) bg-(--bg-key) px-3 py-0 font-mono label-caps text-(--color-text-muted)">
        <FileText size={12} className="shrink-0" aria-hidden />
        <span className="truncate">read</span>
        <span className="ml-auto shrink-0 font-normal normal-case tracking-normal">
          {rangeLabel}
        </span>
      </div>
      <pre className="max-h-[calc(8*1.55em)] sm:max-h-[calc(10*1.55em)] min-w-0 scroll-y whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-xs leading-relaxed text-(--color-text)">
        {body}
      </pre>
    </div>
  )
}
