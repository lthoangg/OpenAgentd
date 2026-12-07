/**
 * A command tab: one background ``shell`` command's output in the dock, as it
 * comes in, read like a shell: the command on a `$ ` line, then what it
 * printed. The toolbar says what the agent called it (if it did), its number,
 * how long it has run or ran, and how it ended, with Copy (the output alone)
 * and, while it runs, Stop. The output follows its end until the reader
 * scrolls up, and file paths and links in it open as they do in the chat.
 */
import { useLayoutEffect, useMemo, useRef } from 'react'
import { Check, Copy } from 'lucide-react'

import { LinkifiedText, FileRefContext, type FileRefOpener } from '@/components/FileRefLink'
import { ShellCommand } from '@/components/ToolCall/ShellCommand'
import { useElapsedClock } from '@/components/ToolCall/useElapsedClock'
import { Button } from '@/components/ui/button'
import { Chip, type ChipTone } from '@/components/ui/chip'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { formatGoalDuration } from '@/lib/goal'
import { requestOpenWorkspaceFile } from '@/lib/open-file-request'
import { STATUS } from '@/lib/status'
import { cn } from '@/lib/utils'
import { useStopCommand } from '@/queries/useSessionsQuery'
import { collapseCarriageReturns } from '@/utils/command-output-text'
import { workspaceRelativePath } from '@/utils/file-refs'
import { DOCK_ACTION_BUTTON_CLASS } from './dock-tab-styles'
import { LoadError } from '@/components/ui/load-error'
import { DockLinesSkeleton } from './DockSkeleton'
import { useCommandOutput, type CommandInfo } from './useCommandOutput'

/** Within this many pixels of the end, the view keeps following new output. */
const FOLLOW_SLACK = 24

/** How an ended command ended, as a terminal says it. */
export function commandEndView(outcome: NonNullable<CommandInfo['outcome']>): { text: string; tone: ChipTone } {
  switch (outcome.end) {
    case 'exited':
      if (outcome.exit_code === null) return { text: 'failed', tone: 'error' }
      return { text: `exit ${outcome.exit_code}`, tone: outcome.exit_code === 0 ? 'success' : 'error' }
    case 'timed_out':
      return { text: 'timed out', tone: 'error' }
    case 'stopped_by_user':
    case 'turn_stopped':
      return { text: 'stopped', tone: 'neutral' }
    case 'cut_off':
      return { text: 'lost on restart', tone: 'neutral' }
    default:
      return { text: 'ended', tone: 'neutral' }
  }
}

function Meta({ info, grow }: { info: CommandInfo; grow: boolean }) {
  const clock = useElapsedClock(typeof info.started_at === 'number' ? info.started_at * 1000 : null, info.running)
  const ran = info.outcome?.ran_seconds
  const time = info.running ? clock : typeof ran === 'number' ? `ran ${formatGoalDuration(ran)}` : null
  return (
    <span className={cn('shrink-0 text-meta text-(--color-text-muted)', grow && 'flex-1')}>
      {/* A phone keeps the time: the tab already names the command. */}
      <span className="max-sm:hidden">Command {info.number}{time ? ' · ' : ''}</span>
      {time}
    </span>
  )
}

export function CommandTabView({ sessionId, number, title, workspace, active }: {
  sessionId: string
  number: number
  /** The tab's title, shown until the first read names the command. */
  title: string
  workspace: string
  /** On show in an open dock: reads pause otherwise. */
  active: boolean
}) {
  const out = useCommandOutput(sessionId, number, active)
  const stop = useStopCommand(sessionId)
  const { copied, copy } = useCopyFeedback()
  const text = useMemo(() => collapseCarriageReturns(out.text), [out.text])
  const scrollRef = useRef<HTMLPreElement>(null)
  const followRef = useRef(true)
  const opener = useMemo<FileRefOpener>(() => ({
    workspace,
    canOpen: (ref) => workspaceRelativePath(ref.path, workspace) !== null,
    open: (ref) => requestOpenWorkspaceFile(ref),
  }), [workspace])

  // Keep the end in view while the reader is at it.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && followRef.current) el.scrollTop = el.scrollHeight
  }, [text])

  const info = out.info
  // The command itself opens the output; the toolbar names only a described
  // one (and the tab's title until the first read).
  const name = info ? info.description : title
  const running = info?.running === true
  const end = info?.outcome ? commandEndView(info.outcome) : null

  const onStop = () => stop.mutate(number, { onSettled: () => out.refresh() })

  let body: React.ReactNode
  if (out.missing) {
    body = <p className="p-4 text-xs text-(--color-text-muted)">This command is not part of the chat any more.</p>
  } else if (!info && out.error) {
    body = <div className="flex h-full items-center justify-center"><LoadError message="Couldn't load the command's output." onRetry={out.refresh} className="m-3" /></div>
  } else if (!info) {
    body = <DockLinesSkeleton label="Loading the command's output" />
  } else {
    body = (
      <pre
        ref={scrollRef}
        data-command-output=""
        onScroll={(e) => {
          const el = e.currentTarget
          followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_SLACK
        }}
        className="h-full scroll-y px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-(--color-text-2) selectable-text"
      >
        <span data-command-line="" className="block text-(--color-text)">
          <span className="select-none text-(--color-text-muted)">$ </span>
          <ShellCommand command={info.command} />
        </span>
        {out.earlierHidden && <span className="block pb-1 font-sans italic text-(--color-text-muted)">Earlier output not shown.</span>}
        {out.logGone ? (
          <span className="font-sans text-(--color-text-muted)">Output no longer available.</span>
        ) : text ? (
          <span data-command-text="">
            <FileRefContext.Provider value={opener}>
              <LinkifiedText text={text} />
            </FileRefContext.Provider>
          </span>
        ) : (
          <span className="font-sans text-(--color-text-muted)">{running ? 'No output yet.' : 'No output.'}</span>
        )}
      </pre>
    )
  }

  return (
    <div data-command-tab="" className="flex h-full min-h-0 flex-col">
      {/* Grows past the toolbar height for a touch-sized Stop. */}
      <div className="flex min-h-(--spacing-toolbar) shrink-0 items-center gap-2 border-b border-(--color-border-subtle) bg-(--bg-page) py-0.5 pr-1.5 pl-3">
        {name && (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium text-(--color-text)" title={name}>{name}</span>
          </span>
        )}
        {info && <Meta info={info} grow={!name} />}
        {running && <Chip tone={STATUS.running.tone} spinner>{STATUS.running.label}</Chip>}
        {end && <Chip tone={end.tone} mono>{end.text}</Chip>}
        <button type="button" className={DOCK_ACTION_BUTTON_CLASS} aria-label="Copy output" title="Copy output" disabled={!text} onClick={() => copy(text)}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </button>
        {running && (
          <Button type="button" size="xs" disabled={stop.isPending} aria-label={`Stop command ${number}`} onClick={onStop}>Stop</Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">{body}</div>
    </div>
  )
}
