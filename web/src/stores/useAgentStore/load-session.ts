/**
 * Loading a session's newest history page into the store: the session's
 * settings, each agent's confirmed rows and usage, the queued steers, and the
 * open question, without losing live content that is newer than the page.
 * Concurrent loads of one visit share a single fetch.
 */
import { sessionHistory } from '@/api/client'
import { takePrefetchedHistory } from '@/lib/session-prefetch'
import { readBlocks } from '@/utils/blocks'
import { isTransientNetworkError } from '@/utils/errors'
import { applyOrphanToolResults, isQueuedKind, parseAgentBlocks, sumUsageFromMessages } from '@/utils/messages'
import type { OrphanToolResult } from '@/utils/messages'
import { applyFailure } from './failure-state'
import { createDefaultAgentStream } from './defaults'
import { memberStreamKey, revokeBlobUrlsFromBlocks, splitAtBoundary } from './helpers'
import { EXPIRED_RESULT_PREFIX, applyQuestion, applyQuestionResolution, openQuestion } from './question-state'
import { settingsMovedSince } from './run-settings-state'
import { applyRevert } from './revert-state'
import { applyHistoryPaging } from './history-paging-state'
import { applyHistoryLoad, isHistoryLoading } from './history-load-state'
import { applyRun, isRunLive, markRowRunning, markRowStopped, reconcileSnapshot, runSince, setAgentStatus } from './run-state'
import {
  dropSnapshotAlignedPrefix,
  dropSnapshotCoveredBlocks,
  hasLiveContent,
  keepLiveIds,
  removePersistedOptimisticUserBlocks,
  snapshotCoverableCount,
} from './history-alignment'
import {
  messagesBeforeRevert,
  messagesBeforeTime,
  newestMessageAt,
  queuedMessagesFromHistory,
  revertBoundaryTime,
} from './history-rows'
import { toPendingQuestion } from './sse-questions'
import type { AgentStore, AgentStream, StoreGet, StoreSet } from './types'
import type { ContentBlock, MessageResponse } from '@/api/types'

/**
 * The blocks shown above where a newer first page starts: the earlier pages
 * a reader scrolled into, which a reload of the same session keeps so the
 * view stays on them. None when the page shares no block with what is shown
 * (another session, or history rewritten).
 */
function olderThanPage(shown: readonly ContentBlock[], page: readonly ContentBlock[]): ContentBlock[] {
  const pageIds = new Set(page.map((b) => b.id))
  const start = shown.findIndex((b) => pageIds.has(b.id))
  return start > 0 ? shown.slice(0, start) : []
}

/**
 * A page's rows say neither when a running call started nor what it printed
 * so far: its card keeps both from the one shown.
 */
function keepRunningTools(stream: AgentStream, page: ContentBlock[]): ContentBlock[] {
  const running = new Map(
    [...readBlocks(stream.blocks), ...readBlocks(stream.currentBlocks)]
      .filter((b) => b.type === 'tool' && b.toolCallId && !b.toolDone)
      .map((b) => [b.toolCallId, b]),
  )
  return page.map((b) => {
    const shown = b.type === 'tool' && !b.toolDone ? running.get(b.toolCallId) : undefined
    return shown ? { ...b, startedAt: shown.startedAt, toolOutput: shown.toolOutput } : b
  })
}

/**
 * Replace a stream's confirmed rows with a history page's, applying the
 * revert boundary. Provider errors only this client saw (they never persist)
 * are kept. ``keepLive``: the live blocks hold newer content and stay, so
 * their blob URLs must too. Blocks older than the page stay (``olderThanPage``).
 */
function installPage(
  stream: AgentStream,
  messages: MessageResponse[],
  keepLive: boolean,
  revertTime: number | null,
  boundary: { boundaryId?: string; boundaryContent?: string | null },
): { hidden: ContentBlock[]; keptOlder: boolean } {
  const localErrors = [...stream.blocks, ...stream.currentBlocks].filter(
    (b) => b.type === 'provider_status' && (b.extra?.status === 'error' || b.extra?.status === 'exhausted' || b.extra?.category === 'provider'),
  )
  if (!keepLive) revokeBlobUrlsFromBlocks(stream.currentBlocks)
  const orphans: Record<string, OrphanToolResult> = {}
  const page = keepRunningTools(stream, parseAgentBlocks(messages, orphans))
  const older = olderThanPage(readBlocks(stream.blocks), page)
  // A result the page cut from its call finishes the kept card, if it is one.
  stream.blocks = older.length > 0 ? [...applyOrphanToolResults(older, orphans), ...page] : page
  // Results whose calls sit in older, not-yet-loaded pages — parked for
  // loadOlderMessages to attach when the owning card scrolls in.
  stream._orphanToolResults = orphans
  if (localErrors.length > 0) {
    const existingIds = new Set(stream.blocks.map((b) => b.id))
    const toKeep = localErrors.filter((b) => !existingIds.has(b.id))
    stream.blocks = [...stream.blocks, ...toKeep]
  }
  return { hidden: splitAtBoundary(stream, [], revertTime, boundary), keptOlder: older.length > 0 }
}

/**
 * Restore a stream's usage from a history page and the server's totals.
 *
 * The server sums the WHOLE session (every page, compaction summaries
 * included), while the visible page only carries the newest
 * `_HISTORY_PAGE_SIZE` rows — a client-side sum over it undercounts longer
 * sessions. Prefer the authoritative total, but never regress below the live
 * SSE value (an in-flight turn may hold events the server has not persisted
 * yet). promptTokens/cachedTokens stay page-derived: they describe the
 * *latest* call, which is always in the newest page. A stream with newer live
 * content keeps its own latest-call figures.
 */
function restoreUsage(
  stream: AgentStream,
  visibleMessages: MessageResponse[],
  totals: { estimated_cost_usd?: number | null; completion_tokens?: number | null },
  keepLive: boolean,
) {
  const pageUsage = sumUsageFromMessages(visibleMessages)
  const prevEstimatedCost = stream.usage?.estimatedCostUsd ?? 0
  const prevCompletionTokens = stream.usage?.completionTokens ?? 0
  const costUsd = typeof totals.estimated_cost_usd === 'number'
    ? totals.estimated_cost_usd
    : (pageUsage.estimatedCostUsd ?? 0)
  const completionTotal = typeof totals.completion_tokens === 'number'
    ? totals.completion_tokens
    : pageUsage.completionTokens
  if (!keepLive) stream.usage = pageUsage
  else stream.usage.promptTokens = stream.usage.promptTokens || pageUsage.promptTokens
  stream.usage.completionTokens = Math.max(prevCompletionTokens, completionTotal)
  stream.usage.estimatedCostUsd = Math.round(Math.max(prevEstimatedCost, costUsd) * 1e8) / 1e8
  stream.usage.totalTokens = stream.usage.promptTokens + stream.usage.completionTokens
}

// Keyed by session generation, id and workspace. Coalesces concurrent
// `loadSession` calls for the same visit to a session — see the comment on
// `loadSessionOnce` below.
const inflightLoadSession = new Map<string, Promise<void>>()

function loadSessionKey(generation: number, sessionId: string, workspace?: string | null) {
  return `${generation}\u0000${sessionId}\u0000${workspace ?? ''}`
}

/**
 * Loads are numbered as they start: one that lands after a load started later
 * describes an older moment, and is dropped.
 */
let lastLoadStarted = 0
let newestLoadLanded = 0

/** See `loadSession` in `types.ts`. */
type LoadSessionOptions = Parameters<AgentStore['loadSession']>[2]

async function loadSessionImpl(
  get: () => AgentStore,
  set: (fn: (draft: AgentStore) => void) => void,
  sessionId: string,
  workspace?: string | null,
  options?: LoadSessionOptions,
): Promise<void> {
  const gen = get()._sessionGeneration
  const load = ++lastLoadStarted
  const superseded = () => get()._sessionGeneration !== gen || load < newestLoadLanded
  const settingsSeq = get().runSettingsState.seq
  // A fresh open (history not here yet) may take the page a sidebar hover
  // prefetched. Its earlier start time only treats more live content as
  // newer than the page, which keeps it.
  const prefetched = isHistoryLoading(get().historyLoad) ? takePrefetchedHistory(sessionId) : null
  const fetchStartedAt = prefetched?.startedAt ?? Date.now()
  // How much live content each stream held before the request went out, so
  // the resolve path can tell it apart from anything appended since.
  const liveCountsAtFetch = new Map(
    Object.entries(get().agentStreams).map(([name, s]) => [name, s.currentBlocks.length]),
  )
  // The question on screen when the request went out. If the live stream
  // changed it during the fetch (asked, answered, dismissed), the stream is
  // newer than the response: a response fetched before a review opened
  // cleared the live card, and the agent looked stuck until the next reload.
  const questionIdAtFetch = openQuestion(get())?.id ?? null
  set((draft) => {
    if (draft.sessionId !== sessionId) applyRun(draft, { type: 'reset' })
  })
  try {
    const liveNames = get().liveAgentNames
    const history = await (prefetched?.promise.catch(() => sessionHistory(sessionId)) ?? sessionHistory(sessionId))
    if (options?.holdUntil) await options.holdUntil.catch(() => {})

    if (superseded()) return
    newestLoadLanded = load

    set((draft) => {
      draft.sessionId = sessionId
      draft.parentSessionId = history.lead.parent_session_id ?? null
      draft.sessionTitle = history.lead.title ?? null
      draft.sessionSentFrom = history.lead.sent_from ?? null
      if (!settingsMovedSince(draft.runSettingsState, settingsSeq)) {
        draft.sessionModel = history.lead.model ?? null
        draft.sessionThinkingLevel = history.lead.thinking_level ?? null
        draft.sessionCredentialId = history.lead.credential_id ?? null
      }
      applyFailure(draft, 'load', { type: 'clear' })

      const memberNames = history.members.map((m) => m.name)
      const isSubagentSession = Boolean(history.lead.parent_session_id)
      const leadName =
        history.lead.agent_name || (isSubagentSession ? 'member' : 'code')
      draft.leadName = leadName
      if (liveNames !== null) draft.liveAgentNames = liveNames

      const allNames = Array.from(new Set([leadName, ...(liveNames ?? []), ...memberNames]))
      draft.agentNames = allNames

      // Prune streams from previously viewed sessions that do not belong here
      const validStreamNames = new Set([leadName, ...memberNames.map((name) => memberStreamKey(leadName, name))])
      Object.keys(draft.agentStreams).forEach((streamName) => {
        if (!validStreamNames.has(streamName)) {
          delete draft.agentStreams[streamName]
        }
      })

      const leadRevertTime = revertBoundaryTime(history.lead)
      const boundaryId = history.lead.revert?.message_id
      const boundaryMsg = boundaryId ? history.lead.messages.find((msg) => msg.id === boundaryId) : undefined
      const boundary = { boundaryId, boundaryContent: boundaryMsg?.content }
      // What each stream's page cuts off at the boundary, for the revert machine.
      const hiddenByStream: Record<string, ContentBlock[]> = {}
      let leadKeptOlder = false

      // The client's run state lags the server: after a /stop the
      // backend keeps unwinding for seconds before its trailing `done` clears
      // the flag, and `session_turn_completed` can arrive over the global
      // stream ahead of that `done` too. When the server says the turn is
      // over it had already persisted it in full, so every live block from
      // before this fetch is now duplicated by the canonical rows below —
      // preserving them is what let the belated `done` append the turn twice.
      // Drop them up front; everything downstream then sees only genuinely
      // newer content and needs no special casing.
      const turnStillRunning = history.lead.running === true
      // Read before this page overwrites it; a switch to another session
      // cleared it when the request went out.
      const believedRunning = isRunLive(draft.sessionRun)
      // What each stream showed before this page lands (before the covered
      // live blocks are dropped), so a just-finished turn keeps its ids.
      const shownBefore = new Map<string, readonly ContentBlock[]>()
      Object.entries(draft.agentStreams).forEach(([name, stream]) => {
        shownBefore.set(name, [...readBlocks(stream.blocks), ...readBlocks(stream.currentBlocks)])
      })
      if (!turnStillRunning) {
        Object.entries(draft.agentStreams).forEach(([name, stream]) => {
          dropSnapshotCoveredBlocks(
            stream,
            snapshotCoverableCount(runSince(draft.sessionRun), fetchStartedAt, liveCountsAtFetch.get(name) ?? 0, 0),
          )
        })
      }

      // Computed against the stream identified by the *resolved* leadName,
      // before anything below overwrites it — see hasLiveContent.
      // Durable, so it outranks whatever the client last saw: a card the user
      // has not resolved is still on the table after a reload, an app restart,
      // or a switch to another device.
      const historyQuestion = history.pending_question
        ? toPendingQuestion(history.pending_question)
        : null
      const shownQuestion = openQuestion(draft)
      const liveQuestionChanged = (shownQuestion?.id ?? null) !== questionIdAtFetch
      const restoredQuestion = liveQuestionChanged ? shownQuestion : historyQuestion
      const awaitingAnswer = restoredQuestion !== null
      // The page's word on an open approval, so the row verdict below leaves
      // the row alone while one waits. A prefetched page can predate an
      // approval that opened since the fetch: the verdict then marks the row
      // running, and the stream's ``approval_requested`` replay — which
      // follows this page — puts the needs-input mark back.
      const approvalOpen = history.approval_open === true
      if (!liveQuestionChanged) {
        // The server closed the card this client showed (another window, a
        // stop or dismissal whose event it missed): record that, or the card
        // would fall back to its persisted placeholder and "wait" for good.
        // An expiry it slept through (a phone in the background) says so in
        // the call's result.
        if (shownQuestion && shownQuestion.id !== historyQuestion?.id) {
          const saved = history.lead.messages.find((row) => row.role === 'tool' && row.tool_call_id === shownQuestion.toolCallId)
          applyQuestionResolution(draft, shownQuestion.id, null, saved?.content?.startsWith(EXPIRED_RESULT_PREFIX) ? 'expired' : 'resolved_elsewhere')
        }
        applyQuestion(draft, { type: 'restore', question: historyQuestion })
      }

      const leadHadNewerActivity = leadName
        ? hasLiveContent(draft.agentStreams[leadName], believedRunning, fetchStartedAt)
        : false
      // After a daemon restart the stream store has forgotten the turn, so
      // ``running`` is false while the question row says otherwise. The row is
      // the durable half, so it wins (``reconcileSnapshot``).
      const verdict = reconcileSnapshot({
        leadRunning: turnStillRunning,
        awaitingAnswer,
        approvalOpen,
        leadKeepsLive: leadHadNewerActivity,
        believedRunning,
        leadStatus: (leadName ? draft.agentStreams[leadName]?.status : undefined) ?? 'idle',
      })
      if (verdict.run) applyRun(draft, verdict.run)

      if (leadName) {
        if (!draft.agentStreams[leadName]) {
          draft.agentStreams[leadName] = createDefaultAgentStream()
        }
        const leadStream = draft.agentStreams[leadName]
        const installed = installPage(leadStream, history.lead.messages, leadHadNewerActivity, leadRevertTime, boundary)
        hiddenByStream[leadName] = installed.hidden
        leadKeptOlder = installed.keptOlder
        if (leadHadNewerActivity) {
          // A running turn keeps its live tail (the in-flight part is not in
          // the snapshot yet), so strip whatever the snapshot already covers
          // instead of rendering both copies.
          if (turnStillRunning) {
            dropSnapshotAlignedPrefix(
              leadStream,
              snapshotCoverableCount(
                runSince(draft.sessionRun),
                fetchStartedAt,
                liveCountsAtFetch.get(leadName) ?? 0,
                leadStream.currentBlocks.length,
              ),
            )
          }
          removePersistedOptimisticUserBlocks(leadStream)
          // The page may have just committed the bubble that showed the send
          // was pending: a lead the server and this client both take for
          // running reads as working without waiting for a stream frame.
          if (verdict.leadStatus) setAgentStatus(leadStream, verdict.leadStatus)
        }
        if (!leadHadNewerActivity) {
          leadStream.currentBlocks = []
          leadStream.currentText = ''
          leadStream.currentThinking = ''
          // A suspended lead is still "running" to the stream store (the turn
          // never closed), but it is waiting, not working — so the question is
          // what distinguishes the two here, not the ``running`` flag.
          if (verdict.leadStatus) setAgentStatus(leadStream, verdict.leadStatus)
          applyRun(draft, { type: 'mark_turn', at: history.lead.running === true && !awaitingAnswer ? Date.now() : null })
        }
        // A turn that just ended keeps its live ids, so it is not rebuilt.
        keepLiveIds(leadStream, shownBefore.get(leadName))
        // The stream forgets a turn once it closes; the session keeps the
        // error that turn stopped on, which takes the composer's place.
        if (!turnStillRunning && !awaitingAnswer && history.lead.last_error) {
          setAgentStatus(leadStream, 'error', history.lead.last_error)
        }
        // No restart bookkeeping needed here: the status assigned above is the
        // snapshot's verdict, and `isAwaitingRestartOutput` only reports a
        // pending restart for a `working` stream. A turn the server says has
        // ended (`idle`) or parked on another question (`waiting_input`) stops
        // matching on its own — which is what keeps the dots from stranding
        // when a reconnecting client missed the whole resumed turn.
        restoreUsage(leadStream, messagesBeforeRevert(history.lead), history.lead, leadHadNewerActivity)
      }

      const confirmedUser = history.lead.messages.filter(
        (m) => m.role === 'user' && !isQueuedKind(m.kind),
      )
      // Queued messages always carry their server id, so they are matched by
      // id alone: matching text dropped any queued "yes" or "continue" the
      // session had already sent once.
      const confirmedUserIds = new Set(confirmedUser.map((m) => m.id))

      const queued = queuedMessagesFromHistory(sessionId, history.lead.messages).filter(
        (msg) => !confirmedUserIds.has(msg.id),
      )
      const queuedIds = new Set(queued.map((msg) => msg.id))
      draft._pendingMessages = [
        ...draft._pendingMessages.filter((msg) => {
          if (msg.sessionId !== sessionId) return true
          if (confirmedUserIds.has(msg.id)) return false
          return queuedIds.has(msg.id) || (msg.submittedAt !== undefined && msg.submittedAt >= fetchStartedAt)
        }),
        ...queued.filter((msg) => !draft._pendingMessages.some((existing) => existing.id === msg.id)),
      ]

      history.members.forEach((member) => {
        // A member named like the session keeps a stream of its own.
        const streamKey = memberStreamKey(leadName, member.name)
        const existingStatus = draft.agentStreams[streamKey]?.status
        const isLiveMember = liveNames === null || liveNames.includes(member.name)
        if (!draft.agentStreams[streamKey]) {
          draft.agentStreams[streamKey] = createDefaultAgentStream()
        }
        const memberStream = draft.agentStreams[streamKey]
        const memberHadNewerActivity = hasLiveContent(memberStream, isRunLive(draft.sessionRun), fetchStartedAt)
        hiddenByStream[streamKey] = installPage(memberStream, member.messages, memberHadNewerActivity, leadRevertTime, boundary).hidden
        if (memberHadNewerActivity && turnStillRunning) {
          dropSnapshotAlignedPrefix(
            memberStream,
            snapshotCoverableCount(
              runSince(draft.sessionRun),
              fetchStartedAt,
              liveCountsAtFetch.get(streamKey) ?? 0,
              memberStream.currentBlocks.length,
            ),
          )
          removePersistedOptimisticUserBlocks(memberStream)
        }
        if (!memberHadNewerActivity) {
          memberStream.currentBlocks = []
          memberStream.currentText = ''
          memberStream.currentThinking = ''
          // A member that stopped on an error keeps it, and what it said.
          if (isLiveMember && member.running !== true && existingStatus === 'error') setAgentStatus(memberStream, 'error', memberStream.lastError)
          else setAgentStatus(memberStream, !isLiveMember ? 'offline' : member.running === true ? 'working' : existingStatus === 'offline' ? 'offline' : 'idle')
        }
        keepLiveIds(memberStream, shownBefore.get(streamKey))
        restoreUsage(memberStream, messagesBeforeTime(member.messages, leadRevertTime), member, memberHadNewerActivity)
      })

      // Any older page still on its way was asked for above the page this
      // replaces; kept earlier pages page on from above the oldest of them.
      const cursor = leadKeptOlder ? draft.historyPaging.cursor : history.has_more ? history.next_cursor : null
      applyHistoryPaging(draft, { type: 'installed', cursor })
      const pinned = history.latest_prompt ? parseAgentBlocks([history.latest_prompt])[0] ?? null : null
      const pinnedShown = pinned !== null && leadKeptOlder && readBlocks(draft.agentStreams[leadName].blocks).some((b) => b.id === pinned.id)
      draft.pinnedPrompt = pinnedShown ? null : pinned
      applyHistoryLoad(draft, { type: 'landed' })
      applyRevert(draft, { type: 'sync', boundary: leadRevertTime, keepsFiles: history.lead.revert?.keep_files === true, hidden: hiddenByStream })
      // Everything in this response is server-confirmed, so nothing is
      // pending reconciliation and the watermark advances to its newest row.
      draft._syncedThrough = newestMessageAt(history)
      Object.values(draft.agentStreams).forEach((stream) => {
        stream._unsyncedBlockIds = []
      })
      draft._workspace = workspace ?? null
      draft._resolvedSessionReadyId = null
      // The sidebar row follows the same verdict as the transcript, so a
      // session opened mid-turn (or reloaded before a stream frame) is marked
      // running, and one this store took for running is cleared when the page
      // says the turn is over: with the event feed down, this page is the
      // only word of that. A session waiting on an answer is left alone: the
      // patch would clear the row's needs-input mark. So is one waiting on a
      // tool approval, whose card the server's list already marks.
      if (verdict.row === 'running') markRowRunning(draft)
      else if (verdict.row === 'stopped') markRowStopped(draft, sessionId)
    })

    if (liveNames === null && get()._sessionGeneration === gen) {
      void get().loadAgentStatus(workspace, gen, sessionId)
    }
  } catch (err) {
    if (superseded()) return
    set((draft) => {
      // A dropped connection is the banner's to report, so it raises no
      // toast; the transcript says it could not load and offers Retry
      // (``history-load-state.ts``), since nothing may reload it on its own.
      const transient = isTransientNetworkError(err)
      const error = err instanceof Error ? err.message : "Couldn't load session"
      if (!transient) applyFailure(draft, 'load', { type: 'fail', error })
      applyHistoryLoad(draft, { type: 'failed', error, transient })
    })
  }
}

export function loadSessionOnce(
  get: StoreGet,
  set: StoreSet,
  sessionId: string,
  workspace?: string | null,
  options?: LoadSessionOptions,
): Promise<void> {
  // Coalesce concurrent calls for the same session into one in-flight
  // fetch. A foreground/visibility resume (useSessionBootstrap) and the
  // global event stream's reconcile (useGlobalEventStream) can both react
  // to the same visibilitychange and call loadSession() for the same
  // session back-to-back. Each independent call takes its own
  // `liveCountsAtFetch` snapshot of `currentBlocks` — if both run against a
  // live turn, the second snapshot can be taken *after* the first call
  // already mutated `currentBlocks` (e.g. via a `connectStream()` replay
  // it kicked off), producing an inconsistent drop-prefix calculation that
  // leaves stale live blocks in place for the next SSE replay to duplicate.
  // Sharing the in-flight promise removes the race outright — every extra
  // caller just awaits the one fetch already covering it.
  // A fetch from an earlier visit (left and reopened while it was out)
  // discards its own answer, so it must not stand in for this one.
  const inflightKey = loadSessionKey(get()._sessionGeneration, sessionId, workspace)
  const existing = inflightLoadSession.get(inflightKey)
  if (existing) return existing
  const promise = loadSessionImpl(get, set, sessionId, workspace, options).finally(() => {
    if (inflightLoadSession.get(inflightKey) === promise) inflightLoadSession.delete(inflightKey)
  })
  inflightLoadSession.set(inflightKey, promise)
  return promise
}

/** A page asked for earlier in this visit is still on its way. */
export function isLoadInflight(generation: number, sessionId: string, workspace?: string | null): boolean {
  return inflightLoadSession.has(loadSessionKey(generation, sessionId, workspace))
}

/** Let the next load of this visit fetch afresh instead of joining the one in flight. */
export function forgetInflightLoad(generation: number, sessionId: string, workspace?: string | null) {
  inflightLoadSession.delete(loadSessionKey(generation, sessionId, workspace))
}
