/**
 * CommandReport: a background shell command's end report in the transcript,
 * one line that reads as a sentence ("Build failed with exit code 3 after
 * 8s") and opens the end of its output. The row's own text is written for
 * the agent; this draws the same facts from `extra.command_exit`. A check-in
 * on a command that still runs (`extra.command_running`) reads the same way.
 */
import { useId } from 'react'
import { ChevronRight } from 'lucide-react'

import { LinkifiedText } from '@/components/FileRefLink'
import { Button } from '@/components/ui/button'
import { Collapsible } from '@/components/ui/collapsible'
import { useStickyFold } from '@/hooks/transcript-scroll/useStickyFold'
import { cn } from '@/lib/utils'
import { commandOutcome, commandOutput, type CommandExit } from '@/utils/command-report'
import { formatInt, formatMessageTime } from '@/utils/format'
import { useOpenCommand } from './open-command-context'

export function CommandReport({ exit, content, timestamp }: { exit: CommandExit; content: string; timestamp?: Date }) {
  const openCommand = useOpenCommand()
  // Closed until the user opens it; closing leaves the header where it was pressed.
  const { open, setOpen, close, anchorRef } = useStickyFold()
  const bodyId = useId()
  const outcome = commandOutcome(exit)
  const name = exit.description || exit.command
  const output = commandOutput(content)
  const cut = exit.shownLines > 0 && exit.shownLines < exit.lines
  return (
    <div data-command-report="" className="group mb-3 flex justify-start">
      <div className="flex min-w-0 max-w-full flex-col items-start gap-2 md:max-w-[85%]">
        <button
          ref={anchorRef}
          type="button"
          onClick={(event) => (open ? close(event.currentTarget) : setOpen(true))}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          className="-mx-1 flex min-h-6 max-w-[calc(100%+0.5rem)] items-center gap-2 rounded-xs px-1 text-left text-xs text-(--color-text-muted) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) pointer-coarse:min-h-9"
        >
          <span data-command-report-head="" className="flex min-w-0 flex-wrap items-center gap-x-1">
            <span className={cn('min-w-0 truncate text-(--color-text)', !exit.description && 'font-mono')}>{name}</span>
            {' '}
            <span className={cn(outcome.failed && 'text-(--color-error)')}>{outcome.text}</span>
          </span>
          <ChevronRight
            size={12}
            aria-hidden="true"
            className={cn('size-3', 'shrink-0 transition-transform duration-(--motion-fast) ease-(--ease-out)', open && 'rotate-90')}
          />
        </button>
        <Collapsible open={open} id={bodyId} className="max-w-full" innerClassName="flex flex-col items-start gap-2">
          <div className="min-w-0 max-w-full rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-4 py-2">
            {output ? (
              <pre className="max-h-[calc(8*1.55em)] scroll-y whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-(--color-text) sm:max-h-[calc(10*1.55em)]">
                <LinkifiedText text={output} />
              </pre>
            ) : (
              <span className="text-xs text-(--color-text-muted)">{exit.end === 'running' ? 'No output yet' : 'No output'}</span>
            )}
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-x-2 text-meta text-(--color-text-muted)">
            {cut && <span>Last {exit.shownLines} of {formatInt(exit.lines)} lines{exit.end === 'running' ? ' so far' : ''}</span>}
            {timestamp && <span>{formatMessageTime(timestamp)}</span>}
            {openCommand && (
              <Button type="button" variant="quiet" size="xs" onClick={() => openCommand(exit.number, name)} aria-label={`Open full output of command ${exit.number}`}>
                Open full output
              </Button>
            )}
          </div>
        </Collapsible>
      </div>
    </div>
  )
}
