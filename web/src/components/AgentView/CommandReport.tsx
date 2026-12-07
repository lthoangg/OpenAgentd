/**
 * CommandReport — a background shell command's end report in the
 * transcript. It sits where a subagent's report does (left, a muted header
 * over a card), and reads as a terminal does: the command (or what the
 * agent called it), its exit code coloured by outcome, how long it ran,
 * then the end of its output in mono. The row's own text is written for the
 * agent; this draws the same facts from `extra.command_exit`. A check-in on
 * a command that still runs (`extra.command_running`) draws the same card,
 * marked as still running, with its output so far.
 *
 * It starts closed, as a tool row does: only the header shows, and clicking
 * it opens the output card. Copy and Open full output work either way.
 */
import { useId } from 'react'
import { Check, ChevronRight, Copy, SquareTerminal } from 'lucide-react'

import { LinkifiedText } from '@/components/FileRefLink'
import { Button } from '@/components/ui/button'
import { Collapsible } from '@/components/ui/collapsible'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { useStickyFold } from '@/hooks/useStickyFold'
import { formatGoalDuration } from '@/lib/goal'
import { cn } from '@/lib/utils'
import { commandOutcome, commandOutput, type CommandExit } from '@/utils/command-report'
import { formatTime } from '@/utils/format'
import { useOpenCommand } from './open-command-context'

const TONE = {
  ok: 'text-(--accent-green-text)',
  error: 'text-(--color-error)',
  neutral: 'text-(--color-text-muted)',
} as const

export function CommandReport({ exit, content, timestamp }: { exit: CommandExit; content: string; timestamp?: Date }) {
  const { copied, copy } = useCopyFeedback()
  const openCommand = useOpenCommand()
  // Closed until the user opens it; closing leaves the header where it was pressed.
  const { open, setOpen, close, anchorRef } = useStickyFold()
  const bodyId = useId()
  const outcome = commandOutcome(exit)
  const output = commandOutput(content)
  const cut = exit.shownLines > 0 && exit.shownLines < exit.lines
  return (
    <div data-command-report="" className="group mb-3 flex justify-start">
      <div className="flex min-w-0 max-w-full flex-col items-start gap-1.5 md:max-w-[85%]">
        <div className="flex max-w-full items-center gap-1.5 px-0.5 text-xs text-(--color-text-muted)">
          <button
            ref={anchorRef}
            type="button"
            onClick={(event) => (open ? close(event.currentTarget) : setOpen(true))}
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            aria-label={`${open ? 'Collapse' : 'Expand'} output of command ${exit.number}`}
            className="-mx-1 flex min-w-0 items-center gap-1.5 rounded-xs px-1 py-0.5 text-left transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) focus-visible:outline-2 focus-visible:outline-(--focus-ring) pointer-coarse:min-h-9"
          >
            <span data-command-report-head="" className="flex min-w-0 items-center gap-1.5">
              <span className="text-meta text-(--color-text-subtle)">Command</span>
              <span className="min-w-0 truncate rounded-xs bg-(--bg-key)/70 px-1.5 py-0.5 font-mono text-meta font-semibold text-(--color-text)">{exit.description || exit.command}</span>
              <span className={`shrink-0 font-mono text-meta font-medium ${TONE[outcome.tone]}`}>{outcome.text}</span>
              <span className="shrink-0 text-meta text-(--color-text-subtle)">· {formatGoalDuration(exit.ranSeconds)}</span>
            </span>
            {timestamp && <span className="shrink-0 text-meta text-(--color-text-subtle)">· {formatTime(timestamp)}</span>}
            <ChevronRight
              size={12}
              aria-hidden="true"
              className={cn('shrink-0 transition-transform duration-(--motion-fast) ease-(--ease-out)', open && 'rotate-90')}
            />
          </button>
          <Button type="button" variant="quiet" size="icon-xs" onClick={() => copy(output || content)} className="ml-0.5" title="Copy output" aria-label="Copy output">
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          </Button>
          {openCommand && (
            <Button type="button" variant="quiet" size="icon-xs" onClick={() => openCommand(exit.number, exit.description || exit.command)} title="Open full output" aria-label={`Open full output of command ${exit.number}`}>
              <SquareTerminal size={14} aria-hidden="true" />
            </Button>
          )}
        </div>
        <Collapsible open={open} id={bodyId} className="max-w-full" innerClassName="flex flex-col items-start gap-1.5">
          <div className="min-w-0 max-w-full rounded-sm border border-(--color-border) bg-(--bg-card) px-3.5 py-2.5">
            {output ? (
              <pre className="max-h-[calc(8*1.55em)] scroll-y whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-(--color-text-2) sm:max-h-[calc(10*1.55em)]">
                <LinkifiedText text={output} />
              </pre>
            ) : (
              <span className="text-xs text-(--color-text-muted)">{exit.end === 'running' ? 'No output yet' : 'No output'}</span>
            )}
          </div>
          {cut && (
            <span className="px-0.5 text-meta text-(--color-text-muted)">
              Last {exit.shownLines} of {exit.lines.toLocaleString('en-US')} lines{exit.end === 'running' ? ' so far' : ''}
            </span>
          )}
        </Collapsible>
      </div>
    </div>
  )
}
