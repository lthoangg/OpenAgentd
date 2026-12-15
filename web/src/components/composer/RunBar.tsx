/**
 * RunBar — the left of a phone's status line above the composer while the
 * agent works: the live mark the transcript's running rows use
 * (``ui/live-mark``), the step it is on and the time
 * the turn has taken (mockup J4 4.1). The line itself (``PhoneStatusLine``)
 * also holds the side questions' "btw" pill. Stop is the Send slot's ■ under it. Steps count the
 * turn's tool calls, and the time runs from the turn's prompt. Hidden off a
 * phone and while the agent is not working (a question waiting on the user
 * is not "running"). While an approval or a question waits for the person
 * the line reads "Waiting for you" instead. It slides open and closed
 * (``ui/collapsible``), so the transcript above it does not jump by a line
 * at the start and end of every run.
 */
import { useEffect, useState } from 'react'
import type { ContentBlock } from '@/api/types'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useAgentStore } from '@/stores/useAgentStore'
import { isLeadWorking, runSince } from '@/stores/useAgentStore/run-state'
import { useSimpleDetail } from '@/stores/useDisplayPrefsStore'
import { Collapsible } from '@/components/ui/collapsible'
import { LiveMark } from '@/components/ui/live-mark'
import { useComposerNeed } from './useComposerNeed'

/**
 * "Running · step 7 · 3:12"; no step before the first tool call. With the
 * Detail setting on Simple: "Working · 3:12", the word the transcript's fold uses.
 */
export function runBarLabel(steps: number, elapsedMs: number, simple = false): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000))
  const time = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
  if (simple) return `Working · ${time}`
  return steps > 0 ? `Running · step ${steps} · ${time}` : `Running · ${time}`
}

type TurnStream = { blocks: readonly ContentBlock[]; currentBlocks: readonly ContentBlock[] }

/**
 * Walks the stream's trailing turn back from its end: ``visit`` gets each
 * block until the turn's prompt (any user block, the boundary the Full
 * transcript draws), which is returned; null when the loaded rows hold none.
 * The live blocks and the stored ones both belong to it: a resume, a reload,
 * or a compaction partway through the turn moves its earlier blocks into
 * ``blocks``.
 */
function walkTurn(stream: TurnStream, visit: (block: ContentBlock) => void): ContentBlock | null {
  for (const list of [stream.currentBlocks, stream.blocks]) {
    for (let i = list.length - 1; i >= 0; i--) {
      const block = list[i]
      if (block.type === 'user') return block
      visit(block)
    }
  }
  return null
}

/** The tool calls of the stream's trailing turn. */
export function turnToolCount(stream: TurnStream): number {
  let count = 0
  walkTurn(stream, (block) => {
    if (block.type === 'tool') count += 1
  })
  return count
}

/**
 * When the trailing turn began (epoch ms): its prompt's time, as the
 * transcript times it. A reload or resume resets the run's own ``since`` to
 * the reconnect, so that is only the fallback. A prompt older than the
 * loaded page is the session's pinned prompt.
 */
export function turnStartedAt(stream: TurnStream, pinnedPrompt: ContentBlock | null, since: number | null = null): number | null {
  const prompt = walkTurn(stream, () => {}) ?? pinnedPrompt
  const promptAt = prompt?.timestamp?.getTime()
  return promptAt !== undefined && Number.isFinite(promptAt) ? promptAt : since
}

export function RunBar() {
  const isPhone = useIsPhone()
  const simple = useSimpleDetail()
  const working = useAgentStore(isLeadWorking)
  const startedAt = useAgentStore((s) => {
    const stream = s.leadName ? s.agentStreams[s.leadName] : undefined
    return stream ? turnStartedAt(stream, s.pinnedPrompt, runSince(s.sessionRun)) : null
  })
  const steps = useAgentStore((s) => {
    const stream = s.leadName ? s.agentStreams[s.leadName] : undefined
    return stream ? turnToolCount(stream) : 0
  })
  const need = useComposerNeed()
  const waiting = need?.kind === 'approval' || need?.kind === 'question'
  const [now, setNow] = useState(() => Date.now())
  const shown = isPhone && (working || waiting)

  useEffect(() => {
    if (!shown || waiting) return
    // The bar stays mounted between runs: start from now, not the last tick.
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [shown, waiting])

  if (!isPhone) return null
  // ``Collapsible`` leaves the page once it has closed, so the line is empty
  // (and takes no room) between runs. Its height sits on the inner box, so
  // that is what slides.
  return (
    <Collapsible open={shown} data-run-bar="" className="min-w-0 flex-1" innerClassName="flex min-h-7 items-center gap-2 pb-1 text-meta text-(--color-text-muted) tabular-nums">
      <span className="flex size-3 shrink-0 items-center justify-center">
        {waiting ? <WaitingDot /> : <LiveMark label={simple ? 'Working' : 'Running'} />}
      </span>
      <span className="min-w-0 truncate">{waiting ? 'Waiting for you' : runBarLabel(steps, startedAt ? now - startedAt : 0, simple)}</span>
    </Collapsible>
  )
}

/** The still dot for "the agent is stopped on you": the warning tone, no breathing ring. */
function WaitingDot() {
  return <span role="img" aria-label="Waiting" className="size-1.5 shrink-0 rounded-full bg-(--accent-orange-text)" />
}

/**
 * A phone's one status line above the composer: the run on the left, the
 * side questions' pill on the right. It takes no room when both are absent
 * (``empty:hidden``; a portalled sheet adds nothing here). The run slides
 * its own height; the pill holds the line's when it stands alone.
 */
export function PhoneStatusLine({ children }: { children: React.ReactNode }) {
  return (
    <div data-phone-status-line="" className="flex items-center gap-2 px-3 has-[[data-btw-pill]]:min-h-7 has-[[data-btw-pill]]:pb-1 empty:hidden">
      {children}
    </div>
  )
}
