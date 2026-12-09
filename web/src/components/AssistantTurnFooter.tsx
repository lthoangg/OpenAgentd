/**
 * Footer rendered at the bottom of a completed assistant turn, plus the
 * `AssistantTurn` wrapper that groups a turn's blocks and decides when to
 * show the footer.
 *
 * Used by both the compact pane (split / unified) and the wide single-agent
 * view. Each view passes its own `renderBlock` so the per-view block visuals
 * (e.g. compact vs roomy `UserBubble`) stay independent.
 */
import { memo, useCallback, useId, useMemo, useState, type ReactNode } from 'react'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { Check, Copy, Info, RotateCcw, TextSelect, type LucideIcon } from 'lucide-react'
import { useChatMenu, type ChatMenuItem } from '@/components/ChatContextMenu'
import { isSelectingReply, selectReply } from '@/lib/select-reply'
import { plural } from '@/lib/plural'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Collapsible } from '@/components/ui/collapsible'
import { Term } from '@/components/ui/term'
import { formatMetaDuration } from '@/components/ui/meta-row'
import { cn } from '@/lib/utils'
import { PINNED_HEADER, useStickyFold } from '@/hooks/useStickyFold'
import { formatTime, formatFullDateTime, lastTurnText } from '@/utils/format'
import { formatCompact, formatInt, formatSpend } from '@/utils/telemetryFormat'
import { turnAccount, turnModel } from '@/utils/turns'
import type { ContentBlock } from '@/api/types'
import { useQuestionAwaitsUser } from '@/components/AskUser'
import { WorkSummaryRow } from '@/components/ReaderTurn'
import { readerSegments, toolRunSegments, turnChangedFiles } from '@/components/ReaderTurn/segments'
import { useIsPhone } from '@/hooks/use-is-phone'
import type { ChangedFileInfo } from '@/components/WorkspacePanel/diff-helpers'
import { TurnFileList } from '@/components/AgentView/TurnFileList'
import { TurnActionButton } from '@/components/AgentView/TurnActionButton'
import { WindowedList } from '@/components/AgentView/WindowedList'
import { useAgentStore } from '@/stores/useAgentStore'
import { openTelemetry } from '@/stores/useTelemetryStore'

export interface AssistantTurnFooterProps {
  /** Blocks belonging to a single assistant turn (no user blocks inside). */
  turnBlocks: ContentBlock[]
  /** Visual density: 'compact' for narrow panes, 'roomy' for the wide view. */
  size?: 'compact' | 'roomy'
  /** Files the turn edited; listed behind "N files changed". */
  changedFiles?: readonly ChangedFileInfo[]
  /** Resend the prompt this turn answers: only the latest turn, where retrying is honest. */
  onRetry?: () => void
}

const NO_FILES: readonly ChangedFileInfo[] = []

/** The files toggle carries numbers, so it is a short pill, not a square. */
const FILES_CLASS = 'relative touch-hit inline-flex h-6 shrink-0 items-center gap-1.5 rounded-xs px-1.5 text-xs text-(--color-text-muted) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) hover:text-(--color-text-2) aria-expanded:bg-(--bg-key) aria-expanded:text-(--color-text-2) pointer-coarse:h-9 pointer-coarse:px-2.5 max-md:pointer-coarse:h-7 max-md:pointer-coarse:gap-1 max-md:pointer-coarse:px-1.5 max-md:pointer-coarse:text-meta'

/**
 * An icon action on the footer (DESIGN.md → Transcript rows): muted, shown at
 * rest, its words in the name and the hint. The same button as the prompt's own
 * Copy and Edit (``TurnActionButton``: 24px, 36px on touch, 28px with a 36px
 * hit area on a phone). The hint is a ``title`` (drawn by the app's title
 * layer): every finished turn has these, and a long transcript mounted a full
 * tooltip component for each.
 */
function FooterAction({ icon: Icon, label, hint, onClick, iconClassName }: { icon: LucideIcon; label: string; hint: string; onClick: () => void; iconClassName?: string }) {
  return (
    <TurnActionButton onClick={onClick} aria-label={label} title={hint}>
      <Icon size={14} aria-hidden="true" className={iconClassName} />
    </TurnActionButton>
  )
}

/** One line of the turn-details popover: a label, then a right-aligned value. */
function DetailRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-(--color-text-muted)">{label}</dt>
      <dd className="min-w-0 truncate text-right font-mono tabular-nums">{children}</dd>
    </div>
  )
}

/**
 * The meta line under a finished turn (DESIGN.md → Transcript rows):
 * ``12.0 s · $0.02`` in muted mono, no icons. A turn shows its model, its
 * time and its Edit once, on the prompt's row (``UserBubble``), so the line
 * leaves them out. The line is a button; its popover lists every number with
 * a label (finish time, full model ID, thinking, duration, tokens in / cached
 * / out, cost) and opens this session in Usage. A popover rather than a
 * tooltip so it works on touch and can hold the link.
 *
 * On touch, a long press on the turn (the element this footer sits in, see
 * ``useChatMenu``) opens the reply's actions as a sheet: Copy, Select text,
 * Retry where ``onRetry`` is given, and Details on a phone. A link, a file
 * or a tool row inside the turn keeps its own menu.
 */
export const AssistantTurnFooter = memo(function AssistantTurnFooter({
  turnBlocks,
  size = 'compact',
  changedFiles = NO_FILES,
  onRetry,
}: AssistantTurnFooterProps) {
  const { copied, copy } = useCopyFeedback()
  const filesFold = useStickyFold()
  const filesId = useId()
  const isPhone = useIsPhone()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const footerData = useMemo(() => {
    // Me lastTurnText walks back to the previous user block; pass the turn directly
    const textContent = lastTurnText(turnBlocks)
    const lastBlock = turnBlocks[turnBlocks.length - 1]
    let responseDurationMs: number | undefined
    let outputTokens = 0
    let inputTokens: number | undefined
    let cachedTokens: number | undefined
    let costUsd = 0
    for (const block of turnBlocks) {
      const usage = block.usage
      if (!usage) continue
      outputTokens += usage.outputTokens ?? 0
      costUsd += usage.costUsd ?? 0
      if (typeof usage.inputTokens === 'number') inputTokens = (inputTokens ?? 0) + usage.inputTokens
      if (typeof usage.cachedTokens === 'number') cachedTokens = (cachedTokens ?? 0) + usage.cachedTokens
    }
    for (let i = turnBlocks.length - 1; i >= 0; i--) {
      const block = turnBlocks[i]
      if (typeof block.responseDurationMs === 'number') {
        responseDurationMs = block.responseDurationMs
        break
      }
    }
    const model = turnModel(turnBlocks)
    return {
      account: turnAccount(turnBlocks),
      textContent,
      timestamp: lastBlock?.timestamp,
      responseDurationMs,
      model: model?.model ?? null,
      thinkingLevel: model?.thinkingLevel,
      outputTokens,
      inputTokens,
      cachedTokens,
      costUsd: Math.round(costUsd * 1e8) / 1e8,
    }
  }, [turnBlocks])
  const { textContent, timestamp, responseDurationMs, model, thinkingLevel, account, outputTokens, inputTokens, cachedTokens, costUsd } = footerData

  const handleCopy = useCallback(() => copy(textContent), [copy, textContent])

  const openInUsage = useCallback(() => {
    const session = useAgentStore.getState().sessionId
    openTelemetry(session ? { session } : {})
  }, [])

  const hasActions = Boolean(textContent || changedFiles.length > 0)

  // Phones keep the row tight: an iPhone mini has ~340px for it.
  const wrapperClass = size === 'roomy' ? 'mt-1 flex min-w-0 flex-wrap items-center gap-1.5 max-md:pointer-coarse:gap-1' : 'mt-0.5 flex min-w-0 flex-wrap items-center gap-1 max-md:pointer-coarse:gap-1'
  const hasUsage = outputTokens > 0 || costUsd > 0
  const additions = changedFiles.reduce((sum, file) => sum + file.additions, 0)
  const deletions = changedFiles.reduce((sum, file) => sum + file.deletions, 0)
  const filesLabel = [
    `${changedFiles.length} ${changedFiles.length === 1 ? 'file' : 'files'} changed`,
    additions > 0 && `${additions} ${additions === 1 ? 'line' : 'lines'} added`,
    deletions > 0 && `${deletions} removed`,
  ].filter(Boolean).join(', ')

  const parts: ReactNode[] = []
  // One line: the account truncates; duration and cost never wrap. Time and
  // model are on the prompt's row, and in the details below.
  if (account) parts.push(<span key="account" data-turn-account className="min-w-0 max-w-[10rem] truncate">{account}</span>)
  if (responseDurationMs !== undefined) parts.push(<span key="dur" className="shrink-0">{formatMetaDuration(responseDurationMs)}</span>)
  if (hasUsage) {
    parts.push(
      <span key="cost" className="shrink-0">{costUsd > 0 ? formatSpend(costUsd) : `${formatCompact(outputTokens)} tok`}</span>,
    )
  }
  const summary = [
    timestamp && formatTime(timestamp),
    model && (thinkingLevel ? `${model} (thinking ${thinkingLevel})` : model),
    account && `account ${account}`,
    responseDurationMs !== undefined && formatMetaDuration(responseDurationMs),
    hasUsage && (costUsd > 0 ? formatSpend(costUsd) : `${formatInt(outputTokens)} output tokens`),
  ].filter(Boolean).join(', ')
  // What Details holds, on one line under it in the reply's sheet.
  const detailsHint = [
    model,
    responseDurationMs !== undefined && formatMetaDuration(responseDurationMs),
    hasUsage && (costUsd > 0 ? formatSpend(costUsd) : `${formatCompact(outputTokens)} tok`),
    timestamp && formatTime(timestamp),
  ].filter(Boolean).join(' · ')
  const replyMenu = useChatMenu('Actions for reply', (surface): ChatMenuItem[] => {
    // In Select text the long press is the system's (a word, the handles).
    if (!surface || isSelectingReply(surface)) return []
    return [
      ...(textContent ? [
        { label: 'Copy', icon: Copy, run: handleCopy },
        { label: 'Select text', icon: TextSelect, afterClose: true, run: () => selectReply(surface) },
      ] : []),
      ...(onRetry ? [{ label: 'Retry', icon: RotateCcw, run: onRetry }] : []),
      ...(isPhone && parts.length > 0 ? [{ label: 'Details', icon: Info, hint: detailsHint, afterClose: true, run: () => setDetailsOpen(true) }] : []),
    ]
  })
  if (!hasActions && parts.length === 0) return null
  const cachePercent = inputTokens && cachedTokens !== undefined && inputTokens > 0
    ? Math.round((cachedTokens / inputTokens) * 100)
    : undefined

  return (
    <>
    {replyMenu.menu}
    {/* Open, the row pins to the top of the transcript while a long file list scrolls under it, so it can close from anywhere. */}
    <div className={cn(wrapperClass, filesFold.open && cn(PINNED_HEADER, 'bg-(--bg-page)'))}>
      {hasActions && (
        <div role="group" aria-label="Turn actions" className="flex min-w-0 flex-wrap items-center gap-x-0.5 max-md:pointer-coarse:gap-x-0">
          {textContent && (
            <FooterAction
              icon={copied ? Check : Copy}
              iconClassName={copied ? 'text-(--accent-green-text)' : undefined}
              // The name and hint stay put; the tick says it was copied.
              label="Copy response"
              hint="Copy response"
              onClick={handleCopy}
            />
          )}
          {changedFiles.length > 0 && (
            <button
              ref={filesFold.anchorRef}
              type="button"
              aria-expanded={filesFold.open}
              aria-controls={filesId}
              aria-label={filesLabel}
              onClick={(event) => (filesFold.open ? filesFold.close(event.currentTarget) : filesFold.setOpen(true))}
              className={FILES_CLASS}
            >
              <span className="tabular-nums">{plural(changedFiles.length, 'file')}</span>
              {(additions > 0 || deletions > 0) && (
                <span className="flex items-center gap-1 font-mono tabular-nums">
                  {additions > 0 && <span className="text-(--color-diff-add-text)">+{additions}</span>}
                  {deletions > 0 && <span className="text-(--color-diff-del-text)">-{deletions}</span>}
                </span>
              )}
            </button>
          )}
        </div>
      )}
      {parts.length > 0 && isPhone && (
        // A phone opens the details as a sheet (mockup J4), not a popover.
        <>
          <button
            type="button"
            aria-label={`Turn details: ${summary}`}
            aria-haspopup="dialog"
            onClick={() => setDetailsOpen(true)}
            className="relative inline-flex min-h-11 min-w-0 max-w-full items-center gap-1 whitespace-nowrap rounded-control px-1 font-mono text-meta tabular-nums text-(--color-text-muted)"
          >
            {parts.flatMap((part, i) => (i === 0 ? [part] : [<span key={`sep-${i}`} aria-hidden className="shrink-0 opacity-60">·</span>, part]))}
          </button>
          <BottomSheet open={detailsOpen} onClose={() => setDetailsOpen(false)} label="Turn details">
            <div data-turn-details-sheet="" className="flex flex-col gap-3 px-4 pb-4">
            <dl className="flex flex-col gap-1.5">
              {timestamp && <DetailRow label="Finished">{formatFullDateTime(timestamp)}</DetailRow>}
              {model && <DetailRow label="Model"><span title={model}>{model}</span></DetailRow>}
              {thinkingLevel && <DetailRow label="Thinking">{thinkingLevel}</DetailRow>}
              {account && <DetailRow label="Account">{account}</DetailRow>}
              {responseDurationMs !== undefined && (
                <DetailRow label={<Term definition="turnDuration">Duration</Term>}>{formatMetaDuration(responseDurationMs)}</DetailRow>
              )}
              {inputTokens !== undefined && <DetailRow label="Input tokens">{formatInt(inputTokens)}</DetailRow>}
              {cachedTokens !== undefined && (
                <DetailRow label={<Term definition="cacheHit">Cached input</Term>}>
                  {formatInt(cachedTokens)}{cachePercent !== undefined ? ` (${cachePercent}%)` : ''}
                </DetailRow>
              )}
              {hasUsage && <DetailRow label="Output tokens">{formatInt(outputTokens)}</DetailRow>}
              {costUsd > 0 && (
                <DetailRow label={<Term definition="spendEstimate">Estimated cost</Term>}>${costUsd.toFixed(4)}</DetailRow>
              )}
            </dl>
            <button
              type="button"
              onClick={openInUsage}
              className="self-start rounded-control text-xs text-(--color-text) underline decoration-(--color-border-strong) underline-offset-2 hover:decoration-current pointer-coarse:min-h-9"
            >
              Open session in Usage
            </button>
            </div>
          </BottomSheet>
        </>
      )}
      {parts.length > 0 && !isPhone && (
        <Popover>
          <PopoverTrigger
            aria-label={`Turn details: ${summary}`}
            aria-haspopup="dialog"
            className="relative touch-hit inline-flex min-w-0 max-w-full items-center gap-1.5 whitespace-nowrap rounded-control px-1 font-mono text-meta tabular-nums text-(--color-text-muted) transition-colors hover:bg-(--color-fill-hover) hover:text-(--color-text-2) pointer-coarse:min-h-9 max-md:pointer-coarse:min-h-7 max-md:pointer-coarse:gap-1"
          >
            {parts.flatMap((part, i) => (i === 0 ? [part] : [<span key={`sep-${i}`} aria-hidden className="shrink-0 opacity-60">·</span>, part]))}
          </PopoverTrigger>
          <PopoverContent align="start" side="top" role="dialog" aria-label="Turn details" className="w-[min(20rem,calc(100vw-1rem))]">
            <dl className="flex flex-col gap-1.5">
              {timestamp && <DetailRow label="Finished">{formatFullDateTime(timestamp)}</DetailRow>}
              {model && <DetailRow label="Model"><span title={model}>{model}</span></DetailRow>}
              {thinkingLevel && <DetailRow label="Thinking">{thinkingLevel}</DetailRow>}
              {account && <DetailRow label="Account">{account}</DetailRow>}
              {responseDurationMs !== undefined && (
                <DetailRow label={<Term definition="turnDuration">Duration</Term>}>{formatMetaDuration(responseDurationMs)}</DetailRow>
              )}
              {inputTokens !== undefined && <DetailRow label="Input tokens">{formatInt(inputTokens)}</DetailRow>}
              {cachedTokens !== undefined && (
                <DetailRow label={<Term definition="cacheHit">Cached input</Term>}>
                  {formatInt(cachedTokens)}{cachePercent !== undefined ? ` (${cachePercent}%)` : ''}
                </DetailRow>
              )}
              {hasUsage && <DetailRow label="Output tokens">{formatInt(outputTokens)}</DetailRow>}
              {costUsd > 0 && (
                <DetailRow label={<Term definition="spendEstimate">Estimated cost</Term>}>${costUsd.toFixed(4)}</DetailRow>
              )}
            </dl>
            <button
              type="button"
              onClick={openInUsage}
              className="self-start rounded-control text-xs text-(--color-text) underline decoration-(--color-border-strong) underline-offset-2 hover:decoration-current pointer-coarse:min-h-9"
            >
              Open session in Usage
            </button>
          </PopoverContent>
        </Popover>
      )}
    </div>
    {changedFiles.length > 0 && (
      <Collapsible open={filesFold.open}>
        <TurnFileList id={filesId} files={changedFiles} />
      </Collapsible>
    )}
    </>
  )
})

export interface AssistantTurnProps {
  /** Blocks belonging to this turn (no user blocks inside). */
  blocks: ContentBlock[]
  /** Absolute index of `blocks[0]` in the parent's full block list. */
  startIndex: number
  /** Number of finalized blocks (i.e. `stream.blocks.length`); blocks at or
   *  past this index are still in-flight when `isWorking` is true. */
  finalizedCount: number
  /** True while the agent is actively streaming. Drives the per-block cursor. */
  isWorking: boolean
  /**
   * True while this pane's turn has not ended — a superset of ``isWorking``
   * that also covers a lead suspended on ``ask_human``, where nothing streams
   * but the turn is still open.
   *
   * Kept separate from ``isWorking`` because the two answer different
   * questions: ``isWorking`` decides whether a *block* is mid-stream, this
   * decides whether the *turn* is over.
   * Defaults to ``isWorking`` for callers with no suspendable turn.
   */
  isTurnOpen?: boolean
  /** True when this turn has no user block after it (i.e. trailing). Only
   *  trailing turns can be "live"; any turn followed by a user message is
   *  finalized regardless of `isWorking`. */
  isTrailingTurn: boolean
  /** Total length of the parent's full block list (for `isLast` cursor). */
  totalBlocks: number
  /** Per-view block renderer. */
  renderBlock: (args: { block: ContentBlock; isStreaming: boolean; isLast: boolean }) => ReactNode
  /** Footer density. */
  size?: 'compact' | 'roomy'
  /**
   * Reader mode: the work folds behind one summary row, and a finished
   * turn lists the files it edited (see ``ReaderTurn/segments.ts``).
   */
  reader?: boolean
  /**
   * When the running turn began (epoch ms), i.e. its prompt was sent.
   * Reader mode's work row shows how long the agent has been working.
   */
  startedAt?: number
  /** Resend this turn's prompt (the latest turn only); offered in the reply's touch sheet. */
  onRetry?: () => void
}

export const AssistantTurn = memo(function AssistantTurn({
  blocks,
  startIndex,
  finalizedCount,
  isWorking,
  isTurnOpen = isWorking,
  isTrailingTurn,
  totalBlocks,
  renderBlock,
  size = 'compact',
  reader = false,
  startedAt,
  onRetry,
}: AssistantTurnProps) {
  // The footer reports on a *finished* turn, so it waits for the turn to close
  // rather than merely for the stream to stop.
  const turnIsOpen = isTurnOpen && isTrailingTurn
  // Narrower: an open turn waiting on ``ask_human`` is not being worked on.
  const turnIsWorking = isWorking && isTrailingTurn
  const awaitsUser = useQuestionAwaitsUser(blocks)
  // A phone's detailed transcript folds runs of finished tool calls too.
  const isPhone = useIsPhone()
  const segments = useMemo(
    () => (reader ? readerSegments(blocks, awaitsUser) : isPhone ? toolRunSegments(blocks, awaitsUser) : null),
    [reader, isPhone, blocks, awaitsUser],
  )
  // Both transcript styles list the files a finished turn edited.
  const changedFiles = useMemo(() => (turnIsOpen ? NO_FILES : turnChangedFiles(blocks)), [turnIsOpen, blocks])
  // A compaction divider ends the fold before it (see ``readerSegments``), so
  // only a fold after the turn's last divider can still be working.
  const lastCompaction = useMemo(() => {
    if (!reader) return -1
    for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i].type === 'compaction') return i
    return -1
  }, [reader, blocks])

  const renderAt = (j: number) => {
    const block = blocks[j]
    const absoluteIdx = startIndex + j
    const isLast = absoluteIdx === totalBlocks - 1
    // Only the block currently receiving output is streaming. Earlier
    // blocks of the same turn are finished the moment the next one opens —
    // flagging them too gave every one of them a typewriter rAF loop with
    // nothing to animate. `appendStreamed` only ever fills the last block
    // of a kind, so the block taking deltas is always the trailing one.
    // Compaction blocks live in `blocks` directly, so their active streaming
    // state is indicated by `block.extra?.state === 'compacting'`.
    const isCompactionStreaming = isWorking && block.type === 'compaction' && block.extra?.state === 'compacting'
    const isStreaming = isCompactionStreaming || (isWorking && absoluteIdx >= finalizedCount && isLast)
    return renderBlock({ block, isStreaming, isLast })
  }
  // One row per piece: a block, or a fold of them. A long turn draws only the
  // rows near the screen (``WindowedList``), and so does a long fold.
  const pieceKeys = useMemo(
    () => (segments
      ? segments.map((segment) => (segment.kind === 'block' ? blocks[segment.index].id : `work-${blocks[segment.indices[0]].id}`))
      : blocks.map((block) => block.id)),
    [segments, blocks],
  )
  const renderPiece = (p: number) => {
    const segment = segments?.[p]
    if (!segment) return renderAt(p)
    if (segment.kind === 'block') return renderAt(segment.index)
    const work = segment.indices.map((j) => blocks[j])
    const lastIndex = segment.indices[segment.indices.length - 1]
    // A phone's tool-run fold holds finished calls only: never live.
    const live = reader && turnIsWorking && segment.indices[0] > lastCompaction
    return (
      <WorkSummaryRow
        foldKey={pieceKeys[p]}
        blocks={work}
        live={live}
        startedAt={startedAt}
        currentStep={live && lastIndex === blocks.length - 1 ? blocks[lastIndex] : null}
      >
        <WindowedList keys={work.map((block) => block.id)} cacheKey={pieceKeys[p]} renderRow={(k) => renderAt(segment.indices[k])} />
      </WorkSummaryRow>
    )
  }

  return (
    // ``data-reply-surface``: the footer's long press hangs here, and on
    // touch the reply's text waits for Select text (index.css).
    <div className="space-y-2" data-reply-surface="">
      {/* Keyed by each piece's first block, so a fold's toggle survives new steps. */}
      <WindowedList keys={pieceKeys} cacheKey={`turn-${blocks[0]?.id ?? startIndex}`} className="space-y-2" renderRow={renderPiece} />
      {!turnIsOpen && (
        <AssistantTurnFooter
          turnBlocks={blocks}
          size={size}
          changedFiles={changedFiles}
          onRetry={onRetry}
        />
      )}
    </div>
  )
})
