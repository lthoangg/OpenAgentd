/**
 * Reader mode's addition to a turn (rules in ``segments.ts``): the row
 * standing in for the work.
 *
 * The row uses the tool-call row language (a leading fold chevron, mono
 * label, no card), so the fold reads as one more step. Opened, the steps render as
 * they do in the detailed transcript, on a hairline. A long fold stays easy
 * to close: the open row pins to the top of the transcript while its steps
 * scroll under it (``useStickyFold``), and a Collapse row ends the steps. An
 * opened step pins its own header just below the row.
 *
 * While the agent works, the row reads "Working · 1m 12s · shell bun test":
 * how long the turn has run, then the step taking output (or the counts so
 * far). The word says it on its own: no dot beside it, and no text blinks.
 * "Working" is in sans; the step stays in mono, as a tool row names it. A
 * turn waiting on the user is not working, so its row shows the counts;
 * one whose step waits for the user's approval reads "Waiting for approval".
 * A compaction divider ends the row before it, which then shows its counts;
 * the steps after the divider get a row of their own.
 *
 * The files a turn changed are listed on every finished turn's footer, in
 * both transcript styles (``AgentView/TurnFileList.tsx``).
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { useIsPhone } from '@/hooks/use-is-phone'

import type { ContentBlock } from '@/api/types'
import { cn } from '@/lib/utils'
import { Collapsible } from '@/components/ui/collapsible'
import { PINNED_HEADER, useStickyFold } from '@/hooks/transcript-scroll/useStickyFold'
import { foldWasOpen, useTranscriptFoldStore } from '@/stores/useTranscriptFoldStore'
import { useApprovalStore } from '@/stores/useApprovalStore'
import { subscribeLiveClock } from '../ToolCall'
import { getToolDisplay } from '../ToolCall/display'
import { isAgentReport } from '@/utils/turns'
import { commandExit, commandOutcome } from '@/utils/command-report'
import { summarizeWork, workSummaryDetail } from './segments'

/** What a running step is doing, as its tool row names it. */
function stepLabel(block: ContentBlock): string {
  if (block.type === 'thinking') return 'Thinking'
  const exit = commandExit(block.extra)
  if (exit) return `Command ${exit.number} ${commandOutcome(exit).text}`
  if (isAgentReport(block)) return `Report from ${String(block.extra?.from_agent)}`
  const name = block.toolName ?? ''
  const display = getToolDisplay(name, block.toolArgs)
  // A shell call without a description is known by its command.
  const command = name === 'shell' && typeof display.formattedArgs === 'string' ? display.formattedArgs.split('\n', 1)[0] : null
  const detail = (display.headerTitle ?? command)?.split('\n', 1)[0]
  return detail ? `${name} ${detail}` : name
}

/** Whole seconds, then minutes, then hours: "59s", "1m 0s", "1h 1m". */
function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** The current time, kept fresh once a second while ``active``. */
function useLiveNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    // A row that sat idle (waiting on the user) holds an old reading.
    setNow(Date.now())
    return subscribeLiveClock(setNow)
  }, [active])
  return now
}

/** Both of the fold's controls; each adds its own text tone. */
const ROW_CLASS = 'group inline-flex max-w-full items-center gap-2 py-1 text-left font-mono phone:font-sans text-xs transition-colors duration-(--motion-instant) pointer-coarse:min-h-9 hover:text-(--color-text)'
/** The row's height (``ROW_CLASS``: one ``text-xs`` line plus ``py-1``, or ``min-h-9`` on touch), so an opened step pins below it. */
const BELOW_ROW = '[--fold-top:1.5rem] pointer-coarse:[--fold-top:2.25rem]'

export function WorkSummaryRow({ foldKey, blocks, live, startedAt, currentStep, children }: {
  /** Names the fold, so it is still open when it comes back into the page. */
  foldKey?: string
  /** The folded blocks. */
  blocks: readonly ContentBlock[]
  /** The agent is working on this turn right now. */
  live: boolean
  /** When the turn began (epoch ms); a live row counts from it. */
  startedAt?: number
  /** The step taking output right now, if the turn ends on one. */
  currentStep?: ContentBlock | null
  children: ReactNode
}) {
  const { open, setOpen, close, anchorRef: rowRef } = useStickyFold(foldWasOpen(foldKey))
  useEffect(() => {
    if (foldKey !== undefined) useTranscriptFoldStore.getState().setOpen(foldKey, open)
  }, [foldKey, open])
  const bodyId = useId()
  const summary = useMemo(() => summarizeWork(blocks), [blocks])
  const detail = workSummaryDetail(summary)
  // A phone counts the run in its run bar above the composer; one clock is enough.
  const isPhone = useIsPhone()
  const now = useLiveNow(live && !isPhone)
  const elapsed = live && !isPhone && startedAt !== undefined && Number.isFinite(startedAt) ? formatElapsed(now - startedAt) : null
  // Memoized so the clock's tick does not re-parse the step's arguments.
  const doing = useMemo(() => (currentStep ? stepLabel(currentStep) : detail), [currentStep, detail])
  // A step of this turn waits on an approval card: the turn is not working.
  const awaitingApproval = useApprovalStore((s) => live && Object.values(s.open).some((card) => blocks.some((b) => b.toolCallId === card.toolCallId)))

  return (
    <div className="my-2 min-w-0">
      {/* Open, the row stays pinned while the steps scroll under it, so it can
          close them from anywhere. */}
      <div className={cn('flex', open && cn(PINNED_HEADER, 'bg-(--bg-page)'))}>
        <button
          ref={rowRef}
          type="button"
          onClick={(event) => (open ? close(event.currentTarget) : setOpen(true))}
          aria-expanded={open}
          aria-controls={bodyId}
          className={cn(ROW_CLASS, 'text-(--color-text)')}
        >
          {/* The fold chevron leads, as in the step list. */}
          <ChevronRight
            size={12}
            aria-hidden
            className={cn('size-3', 'shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast) ease-(--ease-out)', open && 'rotate-90')}
          />
          {live ? (
            <>
              {awaitingApproval
                ? <span className="shrink-0 font-sans font-semibold text-(--accent-orange-text)">Waiting for approval</span>
                : <span className="shrink-0 font-sans font-semibold text-(--color-text)">Working</span>}
              {elapsed && <span className="shrink-0 text-(--color-text-muted)">{` · ${elapsed}`}</span>}
              {doing && <span className="min-w-0 truncate">{` · ${doing}`}</span>}
            </>
          ) : (
            <span className="min-w-0 truncate">{detail || (summary.thought ? 'Thought' : 'Worked')}</span>
          )}
        </button>
      </div>
      {/* Opening and closing fold the steps (height motion), not a cut. */}
      <Collapsible open={open}>
        <div id={bodyId} className={cn('ml-2 min-w-0 border-l border-(--color-border-strong) pl-4', BELOW_ROW)}>
          {children}
          <button
            type="button"
            onClick={(event) => {
              close(event.currentTarget)
              // This button goes with the steps; keep focus on the fold.
              rowRef.current?.focus({ preventScroll: true })
            }}
            aria-controls={bodyId}
            className={cn(ROW_CLASS, 'text-(--color-text-muted)')}
          >
            <span>Collapse</span>
          </button>
        </div>
      </Collapsible>
    </div>
  )
}
