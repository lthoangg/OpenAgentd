/**
 * The turns ``AgentView`` has in the page (``useTranscriptWindow``), between
 * the boxes that stand for the turns out of it. Each row carries
 * ``data-window-row``, which the window measures it by.
 */
import type { ContentBlock } from '@/api/types'
import { isTypedPromptBlock } from '@/stores/useAgentStore/helpers'
import { mcpAppResourceUri } from '@/utils/mcp-app-artifacts'
import type { promptModels, TurnItem } from '@/utils/turns'
import { AssistantTurn, type AssistantTurnProps } from '../AssistantTurnFooter'
import { BlockRenderer } from './BlockRenderer'
import type { OpenSessionHandler } from './UserBubble'

export interface TranscriptRowsProps {
  /** Every turn loaded, and those rendered (the last ``rendered.length``). */
  turnItems: readonly TurnItem[]
  rendered: readonly TurnItem[]
  rowKeys: readonly string[]
  /** The rendered turns in the page, ``[first, last)``, and the boxes' heights. */
  win: { first: number; last: number; before: number; after: number }
  /** Finalized blocks, and those with the live tail. */
  finalizedCount: number
  totalLen: number
  isWorking: boolean
  isTurnOpen: boolean
  reader: boolean
  /** When a run with no loaded prompt started (its pinned prompt's time). */
  pinnedStartedAt: number | undefined
  sessionId: string | undefined
  leadSessionId: string | undefined
  onEdit: (blockId: string) => void
  editLocked: boolean
  promptModelById: ReturnType<typeof promptModels>
  latestMCPAppBlockIds: Set<string>
  onMentionFileOpen?: (path: string) => void
  onOpenSession?: OpenSessionHandler
  renderTurnBlock: AssistantTurnProps['renderBlock']
  /** Resend the latest prompt, when that is honest; the trailing turn offers it. */
  onRetry?: () => void
}

function promptRow(block: ContentBlock, rowKey: string, p: TranscriptRowsProps) {
  return (
    <div key={block.id} data-window-row={rowKey} data-block-id={block.id} data-prompt-id={isTypedPromptBlock(block) ? block.id : undefined}>
      <BlockRenderer
        block={block}
        isStreaming={false}
        sessionId={p.sessionId}
        leadSessionId={p.leadSessionId}
        onEdit={p.onEdit}
        editLocked={p.editLocked}
        promptModel={p.promptModelById.get(block.id)?.model}
        promptThinkingLevel={p.promptModelById.get(block.id)?.thinkingLevel}
        latestMCPAppBlockIds={mcpAppResourceUri(block) ? p.latestMCPAppBlockIds : undefined}
        onMentionFileOpen={p.onMentionFileOpen}
        onOpenSession={p.onOpenSession}
      />
    </div>
  )
}

export function TranscriptRows(p: TranscriptRowsProps) {
  const { turnItems, rendered, rowKeys, win } = p
  const drawnFrom = turnItems.length - rendered.length + win.first
  return (
    <>
      {/* Turns far above the screen, out of the page: as tall as they were. */}
      {win.before > 0 && <div aria-hidden="true" data-window-spacer="before" style={{ height: win.before }} />}
      {rendered.slice(win.first, win.last).map((item, k) => {
        const globalTurnIndex = drawnFrom + k
        const rowKey = rowKeys[win.first + k]
        if (item.kind === 'user') return promptRow(item.block, rowKey, p)
        if (item.kind === 'compaction') {
          // A ``/compact`` or idle compaction after a reply, on its own so
          // the reply keeps its footer (see ``utils/turns.ts``).
          return (
            <div key={item.block.id} data-window-row={rowKey} data-block-id={item.block.id}>
              <BlockRenderer block={item.block} isStreaming={p.isWorking && item.block.extra?.state === 'compacting'} sessionId={p.sessionId} />
            </div>
          )
        }
        // Only the trailing turn (no user block after) can be "live".
        const isTrailingTurn = globalTurnIndex === turnItems.length - 1
        // The running turn is timed from its prompt: unlike the stream's own
        // start mark, the prompt's time survives a reload.
        const prompt = isTrailingTurn ? turnItems[globalTurnIndex - 1] : undefined
        const startedAt = prompt?.kind === 'user' ? prompt.block.timestamp?.getTime() : isTrailingTurn ? p.pinnedStartedAt : undefined
        return (
          <div key={`turn-${item.blocks[0]?.id ?? item.startIndex}`} data-window-row={rowKey}>
            <AssistantTurn
              blocks={item.blocks}
              startIndex={item.startIndex}
              // Only the trailing turn can hold the last or a streaming block;
              // a finished turn gets constants so its memo holds as the
              // transcript grows.
              finalizedCount={isTrailingTurn ? p.finalizedCount : 0}
              isWorking={p.isWorking}
              isTurnOpen={p.isTurnOpen}
              isTrailingTurn={isTrailingTurn}
              totalBlocks={isTrailingTurn ? p.totalLen : 0}
              size="roomy"
              reader={p.reader}
              startedAt={startedAt}
              renderBlock={p.renderTurnBlock}
              onRetry={isTrailingTurn ? p.onRetry : undefined}
            />
          </div>
        )
      })}
      {win.after > 0 && <div aria-hidden="true" data-window-spacer="after" style={{ height: win.after }} />}
    </>
  )
}
