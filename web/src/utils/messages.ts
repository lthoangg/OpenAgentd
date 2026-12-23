import type { AgentUsage, ContentBlock, MessageResponse, ScriptRunSummary, TurnChangedFile } from '@/api/types'
import { isRestartNoteExtra } from '@/lib/restart-note'
import { scriptRunOf } from '@/utils/script-run'
import { FORKED_FROM_KEY, FORKED_ROWS_KEY, forkedFromOf } from '@/utils/forked-session'

/**
 * A ``role='tool'`` result row whose matching assistant ``tool_calls`` row was
 * not in the same parsed batch.
 *
 * History fetches cut at arbitrary row boundaries — the pagination cursor can
 * split a call/result pair across pages, and a turn-tail delta can carry only
 * the result when a mid-turn reconcile already adopted the assistant row (it
 * is persisted before its tools finish). ``parseAgentBlocks`` used to drop such
 * rows silently, losing the result and leaving the card stuck "running".
 * Callers collect them here and attach via {@link applyOrphanToolResults}
 * once the owning card is in reach.
 */
export interface OrphanToolResult {
  content: string
  /** The output stayed on the server (``result_omitted``): its size. */
  omittedBytes?: number
  /** With ``omittedBytes``: what a script's closed row says. */
  scriptRun?: ScriptRunSummary
  /** With ``omittedBytes``, on a failed ``shell`` call: its exit code. */
  exitCode?: number
  serverDurationMs?: number
  mcpApp?: Record<string, unknown>
}

// Me sort messages by timestamp asc, assistant before tool on ties

/**
 * The files a turn changed, as the server sends them (``extra.changed_files``
 * on the turn's last reply, ``done``'s metadata). Rows that are not a file
 * are dropped; anything that is not a list is ``undefined``.
 */
export function turnChangedFilesOf(raw: unknown): TurnChangedFile[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw.flatMap((row) => {
    if (!row || typeof row !== 'object') return []
    const { path, status, additions, deletions } = row as Record<string, unknown>
    if (typeof path !== 'string' || !path || (status !== 'A' && status !== 'M' && status !== 'D')) return []
    return [{
      path,
      status,
      additions: typeof additions === 'number' ? additions : 0,
      deletions: typeof deletions === 'number' ? deletions : 0,
    }]
  })
}

/** Legacy-row guard: pre-2026-05 summary rows had a hardcoded
 *  ``[Summary of earlier conversation]\n`` prefix on the body. The hook
 *  no longer emits it (see ``app/agent/hooks/summarization.py``) but
 *  old sessions still carry it — strip on read so the UI divider stays
 *  clean across legacy + new rows. */
function stripCompactionPrefix(content: string): string {
  const prefix = '[Summary of earlier conversation]\n'
  return content.startsWith(prefix) ? content.slice(prefix.length) : content
}

function sortMessages(msgs: MessageResponse[]): MessageResponse[] {
  const indexed = msgs.map((m, i) => ({ m, i }))
  indexed.sort((a, b) => {
    // seq is the canonical position (anchored rows — compaction summaries,
    // healed tool stubs — sit at their logical spot, not insertion time).
    // Fall back to created_at for locally-built messages that lack it.
    const sa = a.m.seq ?? 0
    const sb = b.m.seq ?? 0
    if (sa > 0 && sb > 0) {
      if (sa !== sb) return sa - sb
      if (a.m.id !== b.m.id) return a.m.id < b.m.id ? -1 : 1
      return a.i - b.i
    }
    const ta = a.m.created_at ? new Date(a.m.created_at).getTime() : 0
    const tb = b.m.created_at ? new Date(b.m.created_at).getTime() : 0
    if (ta !== tb) return ta - tb
    return a.i - b.i
  })
  return indexed.map((x) => x.m)
}

/**
 * What answered (model, thinking level, account), as a block's ``extra``:
 * from a live event's metadata or a saved reply's ``extra``, which name them
 * alike. The composer's chip and the turn's details read it.
 */
export function answererOf(source: unknown): Record<string, string> | null {
  const { model, thinking_level: level, credential_label: account } = (source ?? {}) as Record<string, unknown>
  const text = (v: unknown): v is string => typeof v === 'string' && v !== ''
  if (!text(model)) return null
  return { model, ...(text(level) ? { thinking_level: level } : {}), ...(text(account) ? { credential_label: account } : {}) }
}

// Me extract ContentBlock[] from one assistant MessageResponse
function assistantBlocks(
  msg: MessageResponse,
  pendingToolBlocks: Map<string, ContentBlock>,
  timestamp?: Date,
): ContentBlock[] {
  const blocks: ContentBlock[] = []

  if (msg.reasoning_content) {
    blocks.push({ id: `${msg.id}:thinking`, type: 'thinking', content: msg.reasoning_content, timestamp })
  }

  const extra = msg.extra as {
    duration_ms?: number
    thinking_duration_ms?: number
    usage?: { input?: number; output?: number; cache?: number; cost?: { estimated_usd?: number }; estimated_cost_usd?: number }
    cost?: { estimated_usd?: number }
    estimated_cost_usd?: number
    changed_files?: unknown
    interrupted?: unknown
  } | null
  const responseDurationMs = typeof extra?.duration_ms === 'number' ? extra.duration_ms : undefined
  const answerer = answererOf(msg.extra) ?? undefined
  if (typeof extra?.thinking_duration_ms === 'number' && blocks[0]?.type === 'thinking') {
    blocks[0].thinkingDurationMs = extra.thinking_duration_ms
  }

  // Me text before tools — LLM emits content first, then tool_calls
  if (msg.content) {
    blocks.push({
      id: `${msg.id}:text`,
      type: 'text',
      content: msg.content,
      timestamp,
      responseDurationMs,
      extra: answerer,
    })
  }

  for (const tool of msg.tool_calls ?? []) {
    const name = tool.function?.name ?? tool.id
    let args: string | undefined
    try {
      const parsed = JSON.parse(tool.function?.arguments ?? '{}')
      args = JSON.stringify(parsed, null, 2)
    } catch {
      args = tool.function?.arguments ?? undefined
    }
    const block: ContentBlock = {
      // The tool call's own id is already the stable toolCallId every other
      // reconciliation path (initTool/addTool/completeTool, findConfirmedTool,
      // isSameBlock) matches on — reuse it as the block id too instead of a
      // random one, and fall back to a message-derived id for the rare case
      // a tool call has none.
      id: tool.id || `${msg.id}:tool:${name}`,
      type: 'tool',
      content: '',
      toolName: name,
      toolArgs: args,
      toolCallId: tool.id,
      toolDone: false,
      timestamp,
    }
    if (typeof tool.arguments_bytes === 'number') block.toolArgsBytes = tool.arguments_bytes
    blocks.push(block)
    if (tool.id) pendingToolBlocks.set(tool.id, block)
  }

  // The model names the turn under the prompt even when the reply has no
  // text (it ends on ``ask_human`` or a tool call), so it rides on the first
  // block then.
  if (answerer && blocks.length > 0 && !blocks.some((b) => b.type === 'text')) {
    blocks[0].extra = { ...(blocks[0].extra ?? {}), ...answerer }
  }

  if (extra?.usage && blocks.length > 0) {
    // Same cost fallbacks as ``sumUsageFromMessages``.
    const costUsd = extra.usage.cost?.estimated_usd ?? extra.usage.estimated_cost_usd ?? extra.estimated_cost_usd ?? extra.cost?.estimated_usd ?? 0
    const owner = blocks.find((b) => b.type === 'text') ?? blocks[0]
    owner.usage = { outputTokens: extra.usage.output ?? 0, costUsd }
    if (typeof extra.usage.input === 'number') owner.usage.inputTokens = extra.usage.input
    if (typeof extra.usage.cache === 'number') owner.usage.cachedTokens = extra.usage.cache
  }

  // The turn's changed files ride on its last block, where the footer looks.
  const changedFiles = turnChangedFilesOf(extra?.changed_files)
  if (changedFiles && blocks.length > 0) blocks[blocks.length - 1].turnChangedFiles = changedFiles
  // A stop (the user's, a lead's, a force stop) marks the turn's last reply.
  if (extra?.interrupted === true && blocks.length > 0) blocks[blocks.length - 1].turnInterrupted = true

  return blocks
}

/**
 * Aggregate token usage across all assistant messages in a list.
 * Rules: input = last turn, output = sum all turns, cache = last turn.
 * Reads from message.extra.usage persisted by DatabaseHook.
 *
 * Summary rows (``kind: 'summary'``, role user) carry the summariser call's usage —
 * a real, billed model call — so their output and cost accumulate too. When
 * a summary row is the newest message, its output defines the current input
 * context (the compacted size) so the user immediately sees the reduced usage.
 */
export function sumUsageFromMessages(msgs: MessageResponse[]): AgentUsage {
  const acc: AgentUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0, estimatedCostUsd: 0 }
  let lastInput = 0
  let lastCache = 0
  let lastCachePercent: number | undefined = undefined
  for (const msg of sortMessages(msgs)) {
    const isSummary = msg.kind === 'summary'
    if (msg.role !== 'assistant' && !isSummary) continue
    const extra = msg.extra as {
      usage?: {
        input?: number
        output?: number
        cache?: number
        cache_percent?: number
        cost?: { estimated_usd?: number }
        estimated_cost_usd?: number
      }
      cost?: { estimated_usd?: number }
      estimated_cost_usd?: number
    } | null
    if (!extra) continue
    const usage = extra.usage
    const costUsd =
      usage?.cost?.estimated_usd ??
      usage?.estimated_cost_usd ??
      extra.estimated_cost_usd ??
      extra.cost?.estimated_usd ??
      0
    const o = usage?.output ?? 0
    acc.completionTokens += o
    acc.estimatedCostUsd = Math.round(((acc.estimatedCostUsd ?? 0) + costUsd) * 1e8) / 1e8
    if (!usage) continue
    const inputForCache = typeof usage.input === 'number' && usage.input > 0 ? usage.input : 0
    const cacheTokens = typeof usage.cache === 'number' ? usage.cache : 0
    const calcPercent = typeof usage.cache_percent === 'number'
      ? usage.cache_percent
      : typeof usage.cache === 'number'
      ? (inputForCache > 0 ? Math.round((cacheTokens / inputForCache) * 10000) / 100 : 0)
      : undefined
    if (isSummary) {
      lastInput = usage.output ?? 0
      lastCache = usage.cache ?? 0
      lastCachePercent = calcPercent
    } else if (msg.role === 'assistant') {
      lastInput = usage.input ?? 0
      lastCache = usage.cache ?? 0
      lastCachePercent = calcPercent
    }
  }
  acc.promptTokens = lastInput
  acc.cachedTokens = lastCache
  acc.cachedPercent = lastCachePercent
  acc.totalTokens  = lastInput + acc.completionTokens
  return acc
}

/** The agent a user-role row came from, if an agent (not the user) sent it. */
export function userMessageSender(msg: MessageResponse): string | undefined {
  // Me normalise DB extra: support both old (from_agents: string[]) and new (from_agent: string) formats
  const rawExtra = msg.extra as { routing?: { from_agent?: string; from_agents?: string[] }; from_agent?: string; from_agents?: string[] } | null
  return rawExtra?.from_agent ?? rawExtra?.routing?.from_agent ?? rawExtra?.from_agents?.[0] ?? rawExtra?.routing?.from_agents?.[0]
}

/**
 * Whether a row's ``kind`` puts it in the queue: ``queued`` (a steer a running
 * turn reads before its next step), ``queued_held`` (waits for the turn to
 * end) or ``queued_passive`` (a background command's report the running turn
 * reads, which starts no turn). The kind is the only place the server keeps it.
 */
export function isQueuedKind(kind: string | null | undefined): boolean {
  return kind === 'queued' || kind === 'queued_held' || kind === 'queued_passive'
}

/** A queued row that waits for the running turn to end (``queued_held``). */
export function isHeldKind(kind: string | null | undefined): boolean {
  return kind === 'queued_held'
}

/**
 * A row that ``parseAgentBlocks`` turns into a prompt the user wrote: a user
 * row that is not queued, a summary, an agent's report, a goal turn's
 * hidden reminder (``extra.goal_turn``), or a restart's note
 * (``extra.restart_resume``). Matches the server's ``PROMPT``.
 */
export function isPromptMessage(msg: MessageResponse): boolean {
  if (isQueuedKind(msg.kind) || msg.kind === 'summary') return false
  return msg.role === 'user' && !userMessageSender(msg) && !msg.extra?.goal_turn && !isRestartNoteExtra(msg.extra)
}

/**
 * Parse DB messages into a flat ContentBlock[] for the agent view.
 * User messages → type:'user' block (rendered as user bubble inline)
 * Assistant messages → thinking/tool/text blocks
 * Tool result messages → mutate matching tool block
 *
 * ``orphanToolResults`` (optional): collector for tool result rows whose
 * assistant row is outside this batch — see {@link OrphanToolResult}. Without
 * it those rows are dropped, matching the old behavior.
 */
export function parseAgentBlocks(
  msgs: MessageResponse[],
  orphanToolResults?: Record<string, OrphanToolResult>,
): ContentBlock[] {
  const result: ContentBlock[] = []
  const pendingToolBlocks: Map<string, ContentBlock> = new Map()

  for (const msg of sortMessages(msgs)) {
    if (isQueuedKind(msg.kind)) continue

    // Summaries surface as inline "Session compacted" dividers rather than
    // being hidden — preserves the visual marker across page reloads.
    const forkedFrom = forkedFromOf(msg.extra)
    const resultStart = result.length
    // A row copied into a forked session marks every block it makes; the
    // first one stands for the row (``forked_rows``), a tool result adds its own.
    const markForked = () => {
      if (!forkedFrom) return
      for (let i = resultStart; i < result.length; i++) {
        const block = result[i]
        block.extra = { ...(block.extra ?? {}), [FORKED_FROM_KEY]: forkedFrom, [FORKED_ROWS_KEY]: i === resultStart ? 1 : 0 }
      }
    }

    if (msg.kind === 'summary') {
      const timestamp = msg.created_at ? new Date(msg.created_at) : new Date()
      result.push({
        id: msg.id,
        type: 'compaction',
        content: stripCompactionPrefix(msg.content || ''),
        // ``forced``: a ``/compact`` or idle compaction (see ``utils/turns.ts``).
        extra: msg.extra?.forced === true ? { state: 'compacted', forced: true } : { state: 'compacted' },
        timestamp,
      })
      markForked()
      continue
    }

    if (msg.role === 'user') {
      const fromAgent = userMessageSender(msg)
      const extra = { ...(msg.extra ?? {}) }
      if (fromAgent) extra.from_agent = fromAgent
      const timestamp = msg.created_at ? new Date(msg.created_at) : new Date()
      result.push({
        id: msg.id,
        type: 'user',
        content: msg.content || '',
        extra: Object.keys(extra).length > 0 ? extra : undefined,
        timestamp,
        attachments: msg.attachments ?? undefined,
      })
      markForked()
      continue
    }

    if (msg.role === 'tool' && msg.tool_call_id) {
      const block = pendingToolBlocks.get(msg.tool_call_id)
      const extra = msg.extra as { duration_ms?: number; mcp_app?: Record<string, unknown>; permission?: string } | null
      if (block) {
        const rows = block.extra?.[FORKED_ROWS_KEY]
        if (forkedFrom && block.extra?.[FORKED_FROM_KEY]) {
          block.extra = { ...block.extra, [FORKED_ROWS_KEY]: (typeof rows === 'number' ? rows : 0) + 1 }
        }
        if (msg.result_omitted) {
          block.toolResultBytes = msg.result_bytes ?? 0
          const scriptRun = scriptRunOf(msg.script_run)
          if (scriptRun) block.toolScriptRun = scriptRun
          if (typeof msg.exit_code === 'number') block.toolExitCode = msg.exit_code
        } else block.toolResult = msg.content || ''
        block.toolDone = true
        if (typeof extra?.duration_ms === 'number') {
          // Persisted messages have no client startedAt, so server duration doubles
          // as the display value. Live sessions freeze durationMs from client elapsed.
          block.serverDurationMs = extra.duration_ms
          block.durationMs = extra.duration_ms
        }
        if (extra?.mcp_app) {
          block.extra = {
            ...(block.extra ?? {}),
            mcp_app: extra.mcp_app,
          }
        }
        // What the permission gate did: the row's approval label.
        if (typeof extra?.permission === 'string') block.extra = { ...(block.extra ?? {}), permission: extra.permission }
      } else if (orphanToolResults) {
        const orphan: OrphanToolResult = { content: msg.content || '' }
        if (msg.result_omitted) {
          orphan.omittedBytes = msg.result_bytes ?? 0
          orphan.scriptRun = scriptRunOf(msg.script_run)
          if (typeof msg.exit_code === 'number') orphan.exitCode = msg.exit_code
        }
        if (typeof extra?.duration_ms === 'number') orphan.serverDurationMs = extra.duration_ms
        if (extra?.mcp_app) orphan.mcpApp = extra.mcp_app
        orphanToolResults[msg.tool_call_id] = orphan
      }
      continue
    }

    if (msg.role === 'assistant') {
      const timestamp = msg.created_at ? new Date(msg.created_at) : new Date()
      for (const block of assistantBlocks(msg, pendingToolBlocks, timestamp)) {
        result.push(block)
      }
      markForked()
    }
  }

  return result
}

/**
 * Complete incomplete tool cards in ``blocks`` from ``orphans``, consuming
 * every entry it applies (leftovers stay for a later batch to claim).
 *
 * Matched strictly by ``toolCallId`` and only onto cards that are not done —
 * a finished card keeps its own result, so a stale orphan can never overwrite
 * live state. Returns the original array untouched when nothing applies.
 */
export function applyOrphanToolResults(
  blocks: readonly ContentBlock[],
  orphans: Record<string, OrphanToolResult>,
): readonly ContentBlock[] {
  if (Object.keys(orphans).length === 0) return blocks
  let result: ContentBlock[] | null = null
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.type !== 'tool' || block.toolDone || !block.toolCallId) continue
    const orphan = orphans[block.toolCallId]
    if (!orphan) continue
    if (result === null) result = [...blocks]
    result[i] = {
      ...block,
      toolDone: true,
      ...(orphan.omittedBytes !== undefined ? { toolResultBytes: orphan.omittedBytes } : { toolResult: orphan.content }),
      ...(orphan.scriptRun ? { toolScriptRun: orphan.scriptRun } : {}),
      ...(orphan.exitCode !== undefined ? { toolExitCode: orphan.exitCode } : {}),
      ...(orphan.serverDurationMs !== undefined
        ? { serverDurationMs: orphan.serverDurationMs, durationMs: orphan.serverDurationMs }
        : {}),
      ...(orphan.mcpApp ? { extra: { ...(block.extra ?? {}), mcp_app: orphan.mcpApp } } : {}),
    }
    delete orphans[block.toolCallId]
  }
  return result ?? blocks
}
