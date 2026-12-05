import type { ContentBlock } from '@/api/types'
import { patchFiles } from '@/components/ToolCall/diffUtils'
import { isGoalTurnBlock } from '@/lib/goal'
import { restartNoteInfo } from '@/lib/restart-note'
import { createDefaultAgentStream } from './defaults'
import { setAgentStatus } from './run-state'
import type { AgentError, AgentStore, AgentStream, QuestionClosedReason } from './types'

/**
 * The error of an action the user took that threw: `title` is what could
 * not be done ("Couldn't undo"), the message is why. When what was thrown
 * gives no reason, the message is the title and the toast shows one line.
 */
export function actionError(title: string, thrown: unknown): AgentError {
  return { title, message: thrown instanceof Error ? thrown.message : title }
}

/** Kinds whose live id (``generateBlockId``) differs from the server row's. */
const ADOPTABLE_KINDS = new Set<ContentBlock['type']>(['thinking', 'text'])

function isLiveId(id: string): boolean {
  return id.startsWith('block-')
}

/**
 * The server's copy of a turn the client just streamed, with the live ids
 * back on its thinking and text blocks.
 *
 * The transcript keys a turn and its step folds by their first block's id.
 * Live blocks have client ids and the server rows derive theirs from the
 * message id, so swapping one for the other at the end of a turn remounted
 * the finished turn: folds the reader opened closed again, and the shrink
 * pulled them off what they were reading. These ids are display-only (edit
 * and revert act on user and tool rows, whose ids already match).
 *
 * Pairs blocks of the same kind from the end and stops at the first pair
 * whose text differs, so an id is never lent to a different answer.
 * ``inUse`` holds ids that stay elsewhere (``currentBlocks``), never lent.
 * Returns ``next`` itself when nothing changes.
 */
export function adoptLiveBlockIds(
  previous: readonly ContentBlock[],
  next: readonly ContentBlock[],
  inUse: ReadonlySet<string> = new Set(),
): readonly ContentBlock[] {
  if (!previous.some((b) => ADOPTABLE_KINDS.has(b.type) && isLiveId(b.id))) return next
  const nextIds = new Set(next.map((b) => b.id))
  const previousIds = new Set(previous.map((b) => b.id))
  let result: ContentBlock[] | null = null
  for (const kind of ADOPTABLE_KINDS) {
    const live = previous.filter((b) => b.type === kind && isLiveId(b.id) && !nextIds.has(b.id) && !inUse.has(b.id))
    const fresh: number[] = []
    next.forEach((b, i) => {
      if (b.type === kind && !isLiveId(b.id) && !previousIds.has(b.id)) fresh.push(i)
    })
    for (let l = live.length - 1, f = fresh.length - 1; l >= 0 && f >= 0; l--, f--) {
      const target = next[fresh[f]]
      if ((live[l].content ?? '').trim() !== (target.content ?? '').trim()) break
      result ??= [...next]
      result[fresh[f]] = { ...target, id: live[l].id }
    }
  }
  return result ?? next
}

/** Unknown wire reasons use the card's generic closed label. */
export function parseQuestionClosedReason(raw: unknown): QuestionClosedReason | null {
  if (raw === undefined || raw === null) return 'dismissed'
  switch (raw) {
    case 'dismissed':
      return 'dismissed'
    case 'superseded':
      return 'superseded'
    case 'expired':
      return 'expired'
    case 'resolved_elsewhere':
      return 'resolved_elsewhere'
    default:
      return null
  }
}

/**
 * Append locally-produced blocks to ``stream.blocks`` and tag them unsynced so
 * ``reconcileTurnTail`` swaps exactly these for the server's canonical rows
 * instead of appending them a second time.
 */
export function appendLocalBlocks(stream: AgentStream, blocks: ContentBlock[]) {
  if (blocks.length === 0) return
  // Pushed in place: ``stream`` is an Immer draft, and spreading its
  // session-sized ``blocks`` would draft every confirmed block just to add a
  // turn's worth at the end.
  const unsynced = (stream._unsyncedBlockIds ??= [])
  for (const block of blocks) {
    stream.blocks.push(block)
    unsynced.push(block.id)
  }
}

/**
 * Apply an append-only transform to ``stream.blocks``, tagging whatever it
 * added as unsynced.
 *
 * The new blocks are identified by length delta, which holds only because
 * every caller (``startCompaction`` / ``endCompaction``) either appends or
 * edits in place — never removes or reorders. Keep that contract if you touch
 * those helpers.
 */
export function applyLocalBlockTransform(
  stream: AgentStream,
  transform: (blocks: ContentBlock[]) => ContentBlock[],
) {
  const before = stream.blocks.length
  const next = transform(stream.blocks)
  stream.blocks = next
  if (next.length > before) {
    stream._unsyncedBlockIds = [
      ...(stream._unsyncedBlockIds ?? []),
      ...next.slice(before).map((b) => b.id),
    ]
  }
}

export const FS_MUTATING_TOOLS = new Set([
  'patch',
  'shell',
  // Plugin tools and MCP servers can write files too (image and video generation does).
  'mcp',
])

export const SCHEDULER_MUTATING_TOOLS = new Set(['schedule'])

export const TODO_MUTATING_TOOLS = new Set(['todo'])

/** Tools whose completion may have changed the session plan. */
export const PLAN_MUTATING_TOOLS = new Set(['plan'])

export function extractToolPaths(
  toolName: string,
  toolArgs: string | undefined,
): string[] | null {
  if (!toolArgs || toolName !== 'patch') return null
  // The envelope, or the short form history sends; a move names both ends.
  const paths = patchFiles(toolArgs).flatMap((file) => (file.moveTo ? [file.path, file.moveTo] : [file.path]))
  return paths.length > 0 ? paths : null
}

export function revokeBlobUrlsFromBlocks(blocks: ContentBlock[]) {
  for (const block of blocks) {
    if (block.attachments) {
      for (const att of block.attachments) {
        if (att.url?.startsWith('blob:')) {
          URL.revokeObjectURL(att.url)
        }
      }
    }
  }
}

/**
 * True for a ``user`` block the human actually typed.
 *
 * Historical child-agent traffic (lead→member handoffs, member→lead reports,
 * interrupt notices)
 * is persisted with ``role='user'`` and an ``extra.from_agent`` naming the
 * sender, so it parses into ``user`` blocks too. The backend's
 * ``is_undo_target`` skips exactly those rows, so anything counting "how many
 * of my messages did /undo take back?" has to skip them as well.
 */
export function isDirectUserBlock(block: ContentBlock): boolean {
  if (block.type !== 'user') return false
  const fromAgent = block.extra?.from_agent
  return !fromAgent || fromAgent === 'user'
}

/**
 * A prompt the user wrote: a direct ``user`` block that is not one of a
 * goal's own turns, which start from a hidden reminder (still an undo target,
 * so ``isDirectUserBlock`` keeps counting them).
 */
export function isTypedPromptBlock(block: ContentBlock): boolean {
  return isDirectUserBlock(block) && !isGoalTurnBlock(block) && restartNoteInfo(block) === null
}

/**
 * Cut a stream's blocks at the revert boundary: what is visible stays in
 * ``stream.blocks``, and the blocks after it are returned, to be handed to
 * the revert machine as that stream's hidden tail. ``hiddenBefore`` is the
 * tail already hidden (a redo, or a deeper undo, starts from all of it);
 * ``boundaryTime`` ``null`` with no hint brings everything back.
 */
export function splitAtBoundary(
  stream: AgentStream,
  hiddenBefore: readonly ContentBlock[],
  boundaryTime: number | null,
  options: {
    includeCurrent?: boolean
    boundaryId?: string | null
    boundaryContent?: string | null
  } = {},
): ContentBlock[] {
  const current = options.includeCurrent ? stream.currentBlocks : []
  const all = [...stream.blocks, ...current, ...hiddenBefore]
  if (options.includeCurrent) {
    // Late SSE deltas (text/thinking) arriving after the revert would
    // otherwise re-seed currentBlocks via appendText/appendThinking and
    // surface as a ghost message. Drop the in-flight scratch state so
    // any straggler tokens land on a clean slate.
    stream.currentBlocks = []
    stream.currentText = ''
    stream.currentThinking = ''
    setAgentStatus(stream, 'idle')
  }

  if (boundaryTime === null && !options.boundaryId && !options.boundaryContent) {
    stream.blocks = all
    return []
  }

  // First block at or after the boundary. Only the *crossing point* is derived
  // from timestamps; everything after it is reverted positionally. That is what
  // makes the scan safe for in-flight blocks, which carry no timestamp until
  // `done` stamps them: an unstamped block reads as t=0, but it trails a stamped
  // one in append order, so the split lands before it either way.
  let splitIdx = all.length
  if (boundaryTime !== null) {
    for (let i = 0; i < all.length; i++) {
      const t = all[i].timestamp?.getTime() ?? 0
      if (t >= boundaryTime) {
        splitIdx = i
        break
      }
    }
  }

  // The two boundary hints are deliberately NOT symmetric — do not "unify" them.
  //
  // `boundaryId` is the server's own row id: authoritative, so it overwrites the
  // timestamp guess outright and may widen the visible range. Optimistic client
  // timestamps on queued messages routinely sit *after* a server boundary, and
  // clamping with Math.min would then revert messages the server kept.
  //
  // `boundaryContent` is only a content-equality heuristic, so it may tighten
  // the split but never widen it: an identical earlier message would otherwise
  // swallow rows that belong to the live tip.
  if (options.boundaryId) {
    const idx = all.findIndex((block) => block.id === options.boundaryId)
    if (idx >= 0) {
      splitIdx = idx
    } else if (options.boundaryContent) {
      for (let i = all.length - 1; i >= 0; i--) {
        const block = all[i]
        if (block.type === 'user' && block.content === options.boundaryContent) {
          splitIdx = Math.min(splitIdx, i)
          break
        }
      }
    } else if (boundaryTime === null) {
      // Boundary id specified but not in `all` (e.g. paged out) and no timestamp
      splitIdx = 0
    }
  } else if (options.boundaryContent) {
    for (let i = all.length - 1; i >= 0; i--) {
      const block = all[i]
      if (block.type === 'user' && block.content === options.boundaryContent) {
        splitIdx = Math.min(splitIdx, i)
        break
      }
    }
  }

  const visible = all.slice(0, splitIdx)
  const reverted = all.slice(splitIdx)
  stream.blocks = visible
  return reverted
}

/**
 * The ``agentStreams`` key of a member's stream. The session's own stream is
 * keyed by its agent name; a member that carries that same name (a fork that
 * started its own ``agent#1``) would overwrite it and leave the transcript
 * empty, so it is keyed apart. Live events name only an agent, so they reach
 * the session's stream, as before.
 */
export function memberStreamKey(leadName: string | null, memberName: string): string {
  return leadName !== null && memberName === leadName ? `${memberName}\u0000member` : memberName
}

/** Make sure the stream an event names (else the lead's) exists and is listed. */
export function ensureAgent(draft: AgentStore, agent?: string) {
  const name = agent || draft.leadName || Object.keys(draft.agentStreams)[0] || 'openagentd'
  if (!draft.agentStreams[name]) draft.agentStreams[name] = createDefaultAgentStream()
  if (!draft.agentNames.includes(name)) draft.agentNames.push(name)
  if (!draft.leadName) draft.leadName = name
}
