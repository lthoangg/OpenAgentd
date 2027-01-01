/**
 * WaitingForLine — at the live end of a session's transcript while it has
 * work coming back to it: agents it handed work to (in this workspace or
 * another) that owe it a reply, and background commands it waits for. It
 * shows while the turn runs and stays after it closes, so the reader sees
 * what is still out: "Waiting for Release build, 12s", or a count from two on, with a list
 * that opens each session and stops each command: a popover on desktop, a
 * sheet on a phone.
 *
 * Only sessions running or stopped on the person count (``activeWaiting``).
 * A delegated agent is a session you can open too: a session row shows its
 * handle (``code#1``) and opens in the workspace it runs in. A command the session does
 * not wait for (a server) is listed so it can be stopped, but the line
 * never says it waits for one: with only servers left it reads "1 command
 * running". Nothing renders when nothing runs.
 */
import { useContext, useState } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'

import type { WaitingItem } from '@/api/types'
import { useElapsedClock } from '@/components/ToolCall/useElapsedClock'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { LiveMark } from '@/components/ui/live-mark'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useIsPhone } from '@/hooks/use-is-phone'
import { STATUS } from '@/lib/status'
import { cn } from '@/lib/utils'
import { countWaiting, onlyAwaited, waitingSessionName, waitingText, type WaitingCounts } from '@/lib/waiting'
import { activeWaiting, sessionWaitingQuery, useStopCommand } from '@/queries/useSessionsQuery'
import { requestOpenSession } from '@/utils/workspace-messages'
import { useOpenCommand } from './open-command-context'

/**
 * Stands in for the app's client where there is none (a transcript rendered
 * on its own), so the query below can be called unconditionally and stay off.
 */
const NO_CLIENT = new QueryClient()

/**
 * The footer's pill size (24px, 36px on touch, 28px on a phone), on the
 * keycap wash at rest so it reads as a control, not as a stray line of text.
 */
const TRIGGER_CLASS = 'relative touch-hit inline-flex h-6 min-w-0 max-w-full items-center gap-2 rounded-full bg-(--bg-key) pr-2 pl-3 text-xs text-(--color-text-muted) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) hover:text-(--color-text) aria-expanded:bg-(--color-fill-hover) aria-expanded:text-(--color-text) pointer-coarse:h-9 pointer-coarse:px-3 max-md:pointer-coarse:h-7 max-md:pointer-coarse:pl-3 max-md:pointer-coarse:pr-2'
/**
 * A row, as a menu row: the wash under the pointer covers the whole row,
 * Stop included, so the row and its Stop read as one thing.
 */
const ROW_CLASS = 'flex min-h-8 phone:min-h-(--phone-row) min-w-0 items-center gap-1 rounded-control pr-1 transition-colors duration-(--motion-instant) pointer-fine:hover:bg-(--color-fill-hover) has-[button:active]:bg-(--bg-key) max-md:pointer-coarse:min-h-(--phone-row)'
/** The row's main part: words on the left, its state on the right. */
const ROW_BODY_CLASS = 'flex min-w-0 flex-1 items-center gap-3 self-stretch rounded-control py-1 pl-2 text-left focus-visible:-outline-offset-2'

/** Running: the live mark and the word, muted; the one mark everything running wears. */
function RunningState() {
  return (
    <span className="flex shrink-0 items-center gap-2 text-meta text-(--color-text-muted)">
      <LiveMark />
      {STATUS.running.label}
    </span>
  )
}

/**
 * `Waiting for Release build, 12s`: what it waits for, by name while that is
 * one thing, else counted (`3 sessions and 1 command, 1 needs you`). The live
 * mark shows while something is coming back; servers alone (`1 command
 * running`) get a still dot.
 */
function TriggerText({ text, items, counts }: { text: string; items: readonly WaitingItem[]; counts: WaitingCounts }) {
  const awaiting = counts.sessions + counts.commands > 0
  const only = onlyAwaited(items, counts)
  const startedAt = only?.kind === 'command' && typeof only.started_at === 'number' ? only.started_at * 1000 : null
  const clock = useElapsedClock(startedAt, startedAt !== null)
  const needYou = counts.needYou
  return (
    <>
      {awaiting ? <LiveMark /> : <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-(--color-text-muted)" />}
      {only
        ? (
          <span className="flex min-w-0">
            <span className="shrink-0 whitespace-pre">{'Waiting for '}</span>
            <span className={cn('truncate', only.kind === 'command' && !only.title && 'font-mono')}>{only.kind === 'command' ? only.title || only.label : waitingSessionName(only)}</span>
            {clock && <span className="shrink-0 whitespace-pre tabular-nums">{`, ${clock}`}</span>}
            {needYou > 0 && <span className="shrink-0 whitespace-pre text-(--accent-orange-text)">{', needs you'}</span>}
          </span>
        )
        : (
          <span className="truncate">
            {text}
            {needYou > 0 && <span className="text-(--accent-orange-text)">{`, ${needYou} ${needYou === 1 ? 'needs' : 'need'} you`}</span>}
          </span>
        )}
      <ChevronDown size={12} aria-hidden="true" className="size-3 shrink-0 text-(--color-text-muted)" />
    </>
  )
}

/**
 * A background command: what the agent called it (else the command), its
 * number and how long it has run, and Stop. Where a dock can show it, the
 * name opens its output in a tab; Stop stays a button of its own.
 */
function CommandRow({ item, onOpen, onStop, stopping }: { item: WaitingItem; onOpen: ((item: WaitingItem) => void) | null; onStop: (number: number) => void; stopping: boolean }) {
  const clock = useElapsedClock(typeof item.started_at === 'number' ? item.started_at * 1000 : null, true)
  const number = item.number ?? 0
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-xs text-(--color-text)', !item.title && 'font-mono')}>{item.title || item.label}</span>
        <span className="block truncate text-meta text-(--color-text-muted)">
          Command {number}{clock ? `, ${clock}` : ''}{item.waited ? '' : ', keeps running'}
        </span>
      </span>
      {item.waited && <RunningState />}
    </>
  )
  return (
    <li className={ROW_CLASS}>
      {onOpen ? (
        <button type="button" aria-label={`Show output of command ${number}: ${item.title || item.label}`} onClick={() => onOpen(item)} className={ROW_BODY_CLASS}>
          {body}
        </button>
      ) : (
        <span className={ROW_BODY_CLASS}>{body}</span>
      )}
      <Button type="button" variant="quiet" size="xs" disabled={stopping} aria-label={`Stop command ${number}`} onClick={() => onStop(number)}>Stop</Button>
    </li>
  )
}

function WaitingRows({ items, onOpen, onOpenCommand, onStop, stopping }: { items: readonly WaitingItem[]; onOpen: (item: WaitingItem) => void; onOpenCommand: ((item: WaitingItem) => void) | null; onStop: (number: number) => void; stopping: number | null }) {
  return (
    <ul className="flex flex-col">
      {items.map((item) => {
        if (item.kind === 'command') return <CommandRow key={`command-${item.number}`} item={item} onOpen={onOpenCommand} onStop={onStop} stopping={stopping === item.number} />
        return (
          <li key={item.session_id} className={ROW_CLASS}>
            <button type="button" onClick={() => onOpen(item)} className={cn(ROW_BODY_CLASS, 'pr-1')}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-(--color-text)">{waitingSessionName(item)}</span>
                <span className="block truncate text-meta text-(--color-text-muted)">{item.label}</span>
              </span>
              {/* Running wears the live mark; a chat stopped on the person keeps its chip, the one thing here to act on. */}
              {item.state === 'needs_input'
                ? <Chip tone={STATUS.needsYou.tone} dot>{STATUS.needsYou.label}</Chip>
                : item.state === 'working' ? <RunningState /> : <span className="shrink-0 text-meta text-(--color-text-muted)">{STATUS.idle.label}</span>}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export function WaitingForLine({ sessionId }: { sessionId: string | undefined }) {
  const isPhone = useIsPhone()
  const [open, setOpen] = useState(false)
  const client = useContext(QueryClientContext)
  const options = sessionWaitingQuery(sessionId)
  const items = activeWaiting(useQuery({ ...options, enabled: options.enabled && Boolean(client) }, client ?? NO_CLIENT).data?.items)
  const stop = useStopCommand(sessionId, client ?? NO_CLIENT)
  const openCommand = useOpenCommand()
  const counts = countWaiting(items)
  const text = waitingText(counts)
  if (!text) return null
  // Something is coming back, or only servers run.
  const awaiting = counts.sessions + counts.commands > 0
  const listLabel = awaiting ? 'Waiting for' : 'Running commands'

  const openSession = (item: WaitingItem) => {
    setOpen(false)
    requestOpenSession({ sessionId: item.session_id, workspace: item.workspace })
  }
  const showCommand = openCommand
    ? (item: WaitingItem) => {
        setOpen(false)
        openCommand(item.number ?? 0, item.title || item.label)
      }
    : null
  const rows = <WaitingRows items={items} onOpen={openSession} onOpenCommand={showCommand} onStop={(number) => stop.mutate(number)} stopping={stop.isPending ? stop.variables ?? null : null} />

  if (isPhone) {
    return (
      <div data-waiting-for="" className="flex min-w-0">
        <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} className={TRIGGER_CLASS}>
          <TriggerText text={text} items={items} counts={counts} />
        </button>
        <BottomSheet open={open} onClose={() => setOpen(false)} label={listLabel} title={listLabel}>
          <div data-waiting-sheet="" className="flex flex-col gap-2 px-2 pb-4">
            {awaiting && <p className="px-2 text-xs text-(--color-text-muted)">This session goes on when these report back.</p>}
            {rows}
          </div>
        </BottomSheet>
      </div>
    )
  }

  return (
    <div data-waiting-for="" className="flex min-w-0">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger aria-haspopup="dialog" className={TRIGGER_CLASS}>
          <TriggerText text={text} items={items} counts={counts} />
        </PopoverTrigger>
        <PopoverContent align="start" side="top" role="dialog" aria-label={listLabel} className="w-[min(22rem,calc(100vw-1rem))] gap-0 p-1">
          {rows}
        </PopoverContent>
      </Popover>
    </div>
  )
}
