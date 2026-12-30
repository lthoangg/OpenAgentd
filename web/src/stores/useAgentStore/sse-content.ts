/**
 * What a turn streams into its live blocks: text and thinking deltas, tool
 * cards from call to result, and the caches a finished tool makes stale.
 * Deltas are batched (``applySSEDeltaBatch``) so a burst costs one render.
 */
import {
  appendStreamedInto,
  dropStreamedInto,
  initToolInto,
  addToolInto,
  appendToolOutputInto,
  completeToolInto,
  readBlocks,
  toolStartedAt,
} from '@/utils/blocks'
import type { ToolResultArrival } from '@/utils/blocks'
import { answererOf } from '@/utils/messages'
import { scriptRunOf } from '@/utils/script-run'
import {
  FS_MUTATING_TOOLS,
  PLAN_MUTATING_TOOLS,
  SCHEDULER_MUTATING_TOOLS,
  ensureAgent,
  extractToolPaths,
} from './helpers'
import { endAttachReplay } from './sse-turn'
import { applyReplay, mayReplayText } from './replay-state'
import { applyRun, runSince } from './run-state'
import { dropSnapshotAlignedPrefix } from './history-alignment'
import type { AgentStream, CacheInvalidation, AgentStore, StoreGet, StoreSet } from './types'
import type { ContentBlock } from '@/api/types'

type BufferedTextKind = 'message' | 'thinking'

export type BufferedSSEDelta = {
  type: BufferedTextKind | 'tool_output_delta'
  data: Record<string, unknown>
}

export function isBufferedSSEDelta(type: string): type is BufferedSSEDelta['type'] {
  return type === 'message' || type === 'thinking' || type === 'tool_output_delta'
}

/** The first frame of a live turn that has no start yet marks it (``mark_turn``); a run that is not live has no turn to mark. */
function markTurnStarted(draft: AgentStore) {
  if (runSince(draft.sessionRun) === null) applyRun(draft, { type: 'mark_turn', at: Date.now() })
}

/**
 * The first new block after an attach: what the feed was cut in is an earlier
 * step, and goes when the history shown already holds that step whole.
 */
function dropSavedCut(stream: AgentStream) {
  dropSnapshotAlignedPrefix(stream, stream.currentBlocks.length - 1)
}

function appendStreamingText(
  draft: AgentStore,
  agent: string,
  kind: BufferedTextKind,
  text: string,
  metadata: unknown,
) {
  const name = agent || draft.leadName || Object.keys(draft.agentStreams)[0] || 'openagentd'
  ensureAgent(draft, name)
  const stream = draft.agentStreams[name]
  markTurnStarted(draft)
  // Only the first chunk of each kind after an attach can be a replay
  // snapshot; spending it makes later deltas concatenate unconditionally
  // (see ``replay-state.ts`` and `replayedLength` in blocks.ts). With no
  // attach there is no replay: the worst case is then visibly doubled text
  // that a reload clears, rather than silently swallowed tokens.
  const replayPossible = mayReplayText(draft.streamReplay, name, kind)
  if (replayPossible) applyReplay(draft, { type: 'text_chunk', agent: name, text: kind })
  const blockType = kind === 'thinking' ? 'thinking' : 'text'
  const blocksBefore = stream.currentBlocks.length
  appendStreamedInto(stream.currentBlocks, blockType, text, replayPossible)
  if (replayPossible && stream.currentBlocks.length > blocksBefore) dropSavedCut(stream)
  const last = stream.currentBlocks[stream.currentBlocks.length - 1]
  if (last?.type !== blockType) return
  if (blockType === 'text' && !last.startedAt) last.startedAt = Date.now()
  // Thinking names the model too: a reply with no text still names it
  // under its prompt (see ``promptModels``).
  const answerer = answererOf(metadata)
  if (answerer) last.extra = { ...(last.extra ?? {}), ...answerer }
}

/**
 * True when the agent's confirmed ``blocks`` hold a still-running card for
 * this tool call. Happens when a mid-turn ``loadSession`` reconciles the
 * persisted assistant row (saved *before* its tools finish executing) while
 * the tool is still live — later tool events must reach that card instead of
 * targeting ``currentBlocks`` and silently vanishing, which left the card
 * stuck "running" until a full reload. Matched strictly by ``toolCallId``;
 * the name-based fallback stays live-only so orphaned incomplete cards in
 * history are never completed by an unrelated event.
 */
function findConfirmedTool(draft: AgentStore, agent: string, toolCallId: string | undefined): ContentBlock | undefined {
  if (!toolCallId) return undefined
  // Read-only: the session-sized rows are scanned without drafting each one.
  return readBlocks(draft.agentStreams[agent].blocks).find(
    (b) => b.type === 'tool' && b.toolCallId === toolCallId,
  )
}

function applyBufferedSSEDelta(draft: AgentStore, event: BufferedSSEDelta) {
  endAttachReplay(draft)
  const d = event.data
  const agentName = (d.agent as string) || draft.leadName || Object.keys(draft.agentStreams)[0] || 'openagentd'
  if (event.type === 'message' || event.type === 'thinking') {
    appendStreamingText(draft, agentName, event.type, d.text as string, d.metadata)
    return
  }

  const agent = agentName
  const toolCallId = d.tool_call_id as string | undefined
  ensureAgent(draft, agent)
  const stream = draft.agentStreams[agent]
  if (appendToolOutputInto(stream.currentBlocks, d.name as string, toolCallId, d.text as string)) return
  // No live card — the tool may already sit in the confirmed rows (a mid-turn
  // loadSession reconciles the assistant row before its tools finish). Route
  // the delta there instead of dropping it; matched strictly by id so
  // orphaned history cards are never touched.
  const confirmed = findConfirmedTool(draft, agent, toolCallId)
  if (confirmed && !confirmed.toolDone) {
    appendToolOutputInto(stream.blocks, d.name as string, toolCallId, d.text as string)
  }
}

/** Apply a group of high-frequency text/tool-output deltas in one immer
 * transaction, producing a single Zustand subscriber notification. */
export function applySSEDeltaBatch(set: StoreSet, events: BufferedSSEDelta[]) {
  if (events.length === 0) return
  set((draft) => {
    for (const event of events) applyBufferedSSEDelta(draft, event)
  })
}

/** A reply was cut midway and is asked for again: what the cut attempt sent goes. */
export function onReplyReset(set: StoreSet, d: Record<string, unknown>) {
  set((draft) => {
    const stream = draft.agentStreams[d.agent as string]
    if (stream) dropStreamedInto(stream.currentBlocks, d.text_chars as number, d.thinking_chars as number, d.tool_call_ids as string[])
  })
}

export function onToolCall(set: StoreSet, d: Record<string, unknown>) {
  set((draft) => {
    endAttachReplay(draft)
    const agent = (d.agent as string) || draft.leadName || Object.keys(draft.agentStreams)[0] || 'openagentd'
    ensureAgent(draft, agent)
    markTurnStarted(draft)
    // Replay after a mid-turn reconcile: the card already lives in the
    // confirmed rows — recreating it live would render a duplicate.
    if (findConfirmedTool(draft, agent, d.tool_call_id as string | undefined)) return
    const stream = draft.agentStreams[agent]
    const added = initToolInto(
      stream.currentBlocks,
      d.name as string,
      d.tool_call_id as string | undefined,
      typeof d.duration_ms === 'number' ? d.duration_ms : undefined,
    )
    // A reply that only calls tools still names its model (see ``promptModels``).
    const answerer = answererOf(d.metadata)
    if (added && answerer) stream.currentBlocks[stream.currentBlocks.length - 1].extra = answerer
    // The replay sends a step's text before its calls: with none, this step has none.
    if (added && mayReplayText(draft.streamReplay, agent, 'message') && mayReplayText(draft.streamReplay, agent, 'thinking')) dropSavedCut(stream)
  })
}

export function onToolStart(set: StoreSet, d: Record<string, unknown>) {
  set((draft) => {
    endAttachReplay(draft)
    const agent = (d.agent as string) || draft.leadName || Object.keys(draft.agentStreams)[0] || 'openagentd'
    ensureAgent(draft, agent)
    markTurnStarted(draft)
    const toolCallId = d.tool_call_id as string | undefined
    const elapsedMs = typeof d.elapsed_ms === 'number' ? d.elapsed_ms : undefined
    // Mirrors addTool's own match condition.
    const hasLive = readBlocks(draft.agentStreams[agent].currentBlocks).some(
      (b) =>
        b.type === 'tool' &&
        (toolCallId
          ? b.toolCallId === toolCallId
          : b.toolName === (d.name as string) && b.toolArgs === undefined),
    )
    // Confirmed card already carries its args (persisted with the
    // assistant row) — don't let addTool's fallback spawn a duplicate.
    if (!hasLive && findConfirmedTool(draft, agent, toolCallId)) {
      // Its clock starts here, as a live card's does.
      const card = draft.agentStreams[agent].blocks.find((b) => b.type === 'tool' && b.toolCallId === toolCallId)
      if (card && !card.toolDone) card.startedAt = toolStartedAt(card.startedAt, elapsedMs)
      return
    }
    addToolInto(
      draft.agentStreams[agent].currentBlocks,
      d.name as string,
      d.arguments as string | undefined,
      toolCallId,
      typeof d.duration_ms === 'number' ? d.duration_ms : undefined,
      elapsedMs,
    )
  })
}

export function onToolEnd(set: StoreSet, get: StoreGet, d: Record<string, unknown>) {
  const agent = (d.agent as string) || get().leadName || Object.keys(get().agentStreams)[0] || 'openagentd'
  const toolName = d.name as string
  const toolCallId = d.tool_call_id as string | undefined
  const metadata = d.metadata as Record<string, unknown> | undefined
  const result = typeof d.result === 'string' ? d.result : undefined
  // Most tools' output stays on the server; the card fetches it on open.
  const arrival: ToolResultArrival = metadata?.result_omitted === true
    ? {
        omittedBytes: typeof metadata.result_bytes === 'number' ? metadata.result_bytes : 0,
        scriptRun: scriptRunOf(metadata.script_run),
        exitCode: typeof metadata.exit_code === 'number' ? metadata.exit_code : undefined,
      }
    : result
  const serverDurationMs = typeof d.duration_ms === 'number'
    ? d.duration_ms
    : typeof metadata?.duration_ms === 'number'
      ? metadata.duration_ms
      : undefined
  const mcpApp = metadata?.mcp_app as Record<string, unknown> | undefined
  // What the permission gate did, for the row's approval label.
  const permission = typeof metadata?.permission === 'string' ? metadata.permission : undefined
  const endExtra = mcpApp || permission ? { ...(mcpApp ? { mcp_app: mcpApp } : {}), ...(permission ? { permission } : {}) } : undefined
  set((draft) => {
    ensureAgent(draft, agent)
    const stream = draft.agentStreams[agent]
    // Mirrors completeTool's own matching: exact id, else incomplete
    // card of the same name.
    const hasLive = readBlocks(stream.currentBlocks).some(
      (b) =>
        b.type === 'tool' &&
        ((toolCallId && b.toolCallId === toolCallId) ||
          (b.toolName === toolName && !b.toolDone)),
    )
    const confirmed = hasLive ? undefined : findConfirmedTool(draft, agent, toolCallId)
    if (confirmed && !confirmed.toolDone) {
      // Card was reconciled into the confirmed rows mid-turn — finish
      // it there or it stays "running" until a full reload.
      completeToolInto(
        stream.blocks,
        toolName,
        toolCallId,
        arrival,
        serverDurationMs,
        endExtra,
      )
      return
    }
    completeToolInto(
      stream.currentBlocks,
      toolName,
      toolCallId,
      arrival,
      serverDurationMs,
      endExtra,
    )
  })
  const stream = get().agentStreams[agent]
  const matchesEndedTool = (b: ContentBlock) =>
    b.type === 'tool' &&
    (toolCallId ? b.toolCallId === toolCallId : b.toolName === toolName)
  const block = FS_MUTATING_TOOLS.has(toolName)
    ? stream?.currentBlocks.find(matchesEndedTool) ?? stream?.blocks.find(matchesEndedTool)
    : undefined
  queueToolEndInvalidations(set, get, toolName, block?.toolArgs)
}

/**
 * A call a ``script`` made has ended. It has no card (the script's card
 * stands for it); only the caches a direct call would make stale refresh.
 */
export function onNestedToolEnd(set: StoreSet, get: StoreGet, d: Record<string, unknown>) {
  const toolName = d.name as string
  if (!toolName) return
  queueToolEndInvalidations(set, get, toolName, typeof d.arguments === 'string' ? d.arguments : undefined)
}

/** The caches a finished ``toolName`` call with ``toolArgs`` made stale. */
function queueToolEndInvalidations(
  set: StoreSet,
  get: StoreGet,
  toolName: string,
  toolArgs: string | undefined,
) {
  const events: CacheInvalidation[] = []
  if (FS_MUTATING_TOOLS.has(toolName)) {
    const workspace = get()._workspace
    if (workspace) {
      const paths = extractToolPaths(toolName, toolArgs)
      if (paths && paths.length > 0) {
        events.push({
          kind: 'coding_workspace_paths',
          workspace,
          paths,
        })
      } else {
        events.push({ kind: 'coding_workspace', workspace })
      }
    }
  }
  if (SCHEDULER_MUTATING_TOOLS.has(toolName)) {
    events.push({ kind: 'scheduler' })
  }
  if (PLAN_MUTATING_TOOLS.has(toolName)) {
    const sid = get().sessionId
    if (sid) events.push({ kind: 'plan', sessionId: sid })
  }
  if (toolName === 'team') {
    const sid = get().sessionId
    if (sid) events.push({ kind: 'team', sessionId: sid })
  }
  if (events.length > 0) {
    set((draft) => { draft.cacheInvalidations.push(...events) })
  }
}
