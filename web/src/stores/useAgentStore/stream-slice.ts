import type { StateCreator } from 'zustand'
import { postAgentChat, postAgentCommand, agentStream } from '@/api/client'
import { restoredPromptText } from '@/lib/goal'
import { actionError, applyRevertBoundary, isDirectUserBlock, markRestartPending } from './helpers'
import { NO_QUESTION, applyQuestionResolution, openQuestion } from './question-state'
import { RUN_IDLE, applyRun, isRunLive, markRowStopped, setAgentStatus } from './run-state'
import { LINK_CLOSED, applyLink, isLinkOpen } from './link-state'
import { applySSEDeltaBatch, isBufferedSSEDelta, type BufferedSSEDelta } from './sse-content'
import { createSSEHandler } from './sse-reducer'
import { isTransientNetworkError } from '@/utils/errors'
import {
  decideAbort,
  decideFrame,
  decideReconnectTimer,
  decideSilence,
  decideStreamEnd,
  decideStreamError,
  reconnectDelay,
  type AttachPhase,
} from './stream-connection'
import type { AgentStore } from './types'

export function clearReconnectTimer(state: Pick<AgentStore, '_reconnectTimer'>) {
  if (state._reconnectTimer !== null) {
    clearTimeout(state._reconnectTimer)
    state._reconnectTimer = null
  }
}

/** Controllers `connectStream` aborted to replace them; their stream lives on as the new one. */
const replacedControllers = new WeakSet<AbortController>()

/** Frames of the step in progress: the first one after an attach ends its replay. */
const STEP_CONTENT_FRAMES = new Set(['message', 'thinking', 'tool_call', 'tool_start', 'tool_output_delta', 'tool_end'])

/**
 * How long a feed may stay silent when it should be talking: right after it
 * attaches to a working turn (the server replays the agent status at once),
 * or after a turn started. Longer silence means the feed is not delivering.
 */
export const STREAM_SILENCE_MS = 10_000
/** How long after a global "needs input" the question card may take to arrive. */
export const QUESTION_GRACE_MS = 3_000
/** Past this many silent attempts in a row, stop reloading: the logs say why. */
const MAX_SILENT_ATTEMPTS = 4

const realSetTimeout = globalThis.setTimeout.bind(globalThis)
const realClearTimeout = globalThis.clearTimeout.bind(globalThis)

/**
 * Timers for the silence checks. Captured at load so tests that stub the
 * global timers for reconnect back-off do not see these; tests of the checks
 * replace them here.
 */
export const streamWatchClock = {
  set: (callback: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const handle = realSetTimeout(callback, ms)
    // A watch never keeps a process (or a test worker) alive on its own.
    ;(handle as { unref?: () => void }).unref?.()
    return handle
  },
  clear: (handle: ReturnType<typeof setTimeout> | null) => {
    if (handle !== null) realClearTimeout(handle)
  },
}

/** The live connection's silence check, so a turn start can re-arm it. */
let activeWatch: { abort: AbortController; arm: () => void } | null = null

/** When the live connection last delivered a frame (no store update per frame). */
let lastFrame: { abort: AbortController; at: number } | null = null

function mergeChangedPaths(
  changed: { added: string[]; modified: string[]; removed: string[] } | undefined,
): string[] | undefined {
  if (!changed) return undefined
  const seen = new Set<string>()
  for (const p of changed.added) seen.add(p)
  for (const p of changed.modified) seen.add(p)
  for (const p of changed.removed) seen.add(p)
  return [...seen]
}

function enqueueWorkspaceInvalidation(
  set: (fn: (draft: AgentStore) => void) => void,
  workspace: string | null,
  sessionId: string,
  paths?: string[],
) {
  if (workspace && paths !== undefined) {
    if (paths.length === 0) return
    set((draft) => {
      draft.cacheInvalidations.push({
        kind: 'coding_workspace_paths',
        workspace,
        paths,
      })
    })
    return
  }
  set((draft) => {
    draft.cacheInvalidations.push(
      workspace
        ? { kind: 'coding_workspace', workspace }
        : { kind: 'workspace_files', sessionId },
    )
  })
}

export type StreamSlice = Pick<
  AgentStore,
  | 'agentStreams'
  | 'sessionRun'
  | 'questionCard'
  | 'resolvedQuestions'
  | 'streamLink'
  | 'error'
  | 'setupRequired'
  | '_abortController'
  | '_reconnectTimer'
  | '_silentStreamAttempts'
  | '_directStreamSession'
  | '_unloading'
  | 'cacheInvalidations'
  | 'compactAgent'
  | 'undoAgent'
  | 'revertToMessage'
  | 'redoAgent'
  | 'redoAllAgent'
  | 'pendingDraft'
  | 'consumePendingDraft'
  | 'setPendingDraft'
  | 'stopAgent'
  | 'connectStream'
  | 'streamLiveSince'
  | 'expectStreamActivity'
  | 'expectQuestion'
  | 'resyncStream'
  | 'resolveQuestion'
  | 'markTurnResuming'
  | 'dismissSetupRequired'
  | '_drainCacheInvalidations'
  | '_handleSSEEvent'
>

export const createStreamSlice: StateCreator<
  AgentStore,
  [['zustand/immer', never]],
  [],
  StreamSlice
> = (set, get) => ({
  agentStreams: {},
  sessionRun: RUN_IDLE,
  questionCard: NO_QUESTION,
  resolvedQuestions: {},
  streamLink: LINK_CLOSED,
  error: null,
  setupRequired: null,
  pendingDraft: null,
  _abortController: null,
  _reconnectTimer: null,
  _silentStreamAttempts: 0,
  _directStreamSession: null,
  _unloading: false,
  cacheInvalidations: [],

  compactAgent: async () => {
    const { sessionId, _sessionGeneration: generation } = get()
    if (!sessionId) {
      set((draft) => { draft.error = 'No active session to compact' })
      return
    }

    try {
      const submittedAt = Date.now()
      set((draft) => {
        applyRun(draft, { type: 'start' })
        draft.error = null
        if (draft.leadName && draft.agentStreams[draft.leadName]) {
          draft.agentStreams[draft.leadName]._turnStartedAt = submittedAt
        }
      })
      await postAgentCommand('compact', sessionId)
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      set((draft) => {
        draft._leadRevertTime = null
        Object.values(draft.agentStreams).forEach((stream) => {
          stream._revertedSuffix = []
          stream.revertedCount = 0
          stream.revertedMessages = []
        })
      })
      get().connectStream()
    } catch (err) {
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      set((draft) => {
        draft.error = err instanceof Error ? err.message : "Couldn't compact"
        applyRun(draft, { type: 'end' })
      })
    }
  },

  undoAgent: async ({ restoreDraft = true, keepFiles = false } = {}) => {
    const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
    if (!sessionId) {
      set((draft) => { draft.error = { title: "Couldn't undo", message: 'No active session to undo' } })
      return
    }
    // Reverting mid-stream orphans the in-flight assistant tokens
    // (currentBlocks gets spliced into _revertedSuffix while SSE keeps
    // pushing deltas). Force the user to /stop first — matches the
    // backend precondition in AgentSession.handle_undo.
    if (isRunLive(get().sessionRun)) {
      set((draft) => {
        draft.error = { title: "Couldn't undo", message: 'Cannot undo while agents are working — /stop first' }
      })
      return
    }

    try {
      set((draft) => { draft.error = null })
      const response = await postAgentCommand('undo', sessionId, { keepFiles })
      enqueueWorkspaceInvalidation(set, workspace, sessionId, mergeChangedPaths(response.changed_paths))
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      const boundaryIso = response.message?.created_at
      const boundaryTime = boundaryIso ? new Date(boundaryIso).getTime() : null
      set((draft) => {
        draft._leadRevertTime = boundaryTime
        draft.revertKeepsFiles = response.keep_files === true
        Object.values(draft.agentStreams).forEach((stream) => {
          stream._unsyncedBlockIds = []
          applyRevertBoundary(stream, boundaryTime, {
            includeCurrent: true,
            boundaryId: response.message?.id ?? null,
            boundaryContent: response.message?.content ?? null,
          })
        })
        const restored = restoreDraft && response.message?.role === 'user' && response.message.kind !== 'summary'
          ? restoredPromptText(response.message.content ?? '', response.message.extra)
          : null
        if (restored !== null) {
          draft.pendingDraft = { content: restored, attachments: response.message?.attachments ?? [] }
        }
      })
      return response
    } catch (err) {
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      set((draft) => {
        draft.error = actionError("Couldn't undo", err)
      })
      return undefined
    }
  },

  revertToMessage: async (blockId, { restoreDraft = true, keepFiles = false } = {}) => {
    const leadBlocks = () => {
      const { leadName, agentStreams } = get()
      return (leadName ? agentStreams[leadName]?.blocks : undefined) ?? []
    }
    const blocks = leadBlocks()
    const index = blocks.findIndex((block) => block.id === blockId)
    const target = blocks[index]
    if (!target || !isDirectUserBlock(target)) return null
    if (isRunLive(get().sessionRun)) {
      set((draft) => { draft.error = { title: "Couldn't edit the prompt", message: 'Cannot edit while agents are working — /stop first' } })
      return null
    }
    // The server only steps back one prompt (or compaction) per undo, so walk
    // there. Every later prompt is an undo target, which bounds the loop even
    // if a response is not the boundary we expect.
    const steps = blocks.slice(index).filter((b) => isDirectUserBlock(b) || b.type === 'compaction').length
    for (let step = 0; step < steps; step += 1) {
      const response = await get().undoAgent({ restoreDraft: false, keepFiles })
      if (!response) return null
      if (!leadBlocks().some((block) => block.id === blockId)) break
    }
    if (leadBlocks().some((block) => block.id === blockId)) return null
    const restored = restoreDraft ? restoredPromptText(target.content, target.extra) : null
    if (restored !== null) {
      set((draft) => {
        // ``@path`` mentions come back from the restored text; restoring their
        // attachments too would send each file twice.
        const attachments = (target.attachments ?? []).filter((att) => att.source !== 'mention')
        draft.pendingDraft = { content: restored, attachments }
      })
    }
    return target
  },

  consumePendingDraft: () => {
    const current = get().pendingDraft
    if (current) {
      set((draft) => { draft.pendingDraft = null })
    }
    return current
  },
  setPendingDraft: (draftValue) => {
    set((draft) => { draft.pendingDraft = draftValue })
  },

  redoAgent: async () => {
    const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
    if (!sessionId) {
      set((draft) => { draft.error = { title: "Couldn't redo", message: 'No active session to redo' } })
      return undefined
    }
    if (isRunLive(get().sessionRun)) {
      set((draft) => {
        draft.error = { title: "Couldn't redo", message: 'Cannot redo while agents are working — /stop first' }
      })
      return undefined
    }

    try {
      set((draft) => { draft.error = null })
      const response = await postAgentCommand('redo', sessionId)
      enqueueWorkspaceInvalidation(set, workspace, sessionId, mergeChangedPaths(response.changed_paths))
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      const boundaryIso = response.message?.created_at
      const boundaryTime = boundaryIso ? new Date(boundaryIso).getTime() : null
      set((draft) => {
        draft._leadRevertTime = boundaryTime
        draft.revertKeepsFiles = response.keep_files === true
        Object.values(draft.agentStreams).forEach((stream) => {
          stream._unsyncedBlockIds = []
          applyRevertBoundary(stream, boundaryTime, {
            boundaryId: response.message?.id ?? null,
            boundaryContent: response.message?.content ?? null,
          })
        })
      })
      return response
    } catch (err) {
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes('No undone message to redo')) {
        set((draft) => {
          draft._leadRevertTime = null
          Object.values(draft.agentStreams).forEach((stream) => {
            stream._unsyncedBlockIds = []
            applyRevertBoundary(stream, null)
          })
        })
      } else {
        set((draft) => {
          draft.error = { title: "Couldn't redo", message }
        })
      }
      return undefined
    }
  },

  redoAllAgent: async () => {
    const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
    if (!sessionId) {
      set((draft) => { draft.error = { title: "Couldn't redo", message: 'No active session to redo' } })
      return
    }
    if (isRunLive(get().sessionRun)) {
      set((draft) => {
        draft.error = { title: "Couldn't redo", message: 'Cannot redo while agents are working — /stop first' }
      })
      return
    }

    try {
      set((draft) => { draft.error = null })
      const response = await postAgentCommand('redo-all', sessionId)
      enqueueWorkspaceInvalidation(set, workspace, sessionId, mergeChangedPaths(response.changed_paths))
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      set((draft) => {
        draft._leadRevertTime = null
        Object.values(draft.agentStreams).forEach((stream) => {
          stream._unsyncedBlockIds = []
          applyRevertBoundary(stream, null)
        })
      })
      return response
    } catch (err) {
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes('No undone message to redo')) {
        set((draft) => {
          draft._leadRevertTime = null
          Object.values(draft.agentStreams).forEach((stream) => {
            stream._unsyncedBlockIds = []
            applyRevertBoundary(stream, null)
          })
        })
      } else {
        set((draft) => {
          draft.error = { title: "Couldn't redo", message }
        })
      }
      return undefined
    }
  },

  resolveQuestion: (
    questionId: string,
    answers: string[][] | null,
    reason,
  ) => {
    set((draft) => {
      applyQuestionResolution(draft, questionId, answers, reason)
    })
  },

  markTurnResuming: () => {
    set((draft) => {
      const lead = draft.leadName ? draft.agentStreams[draft.leadName] : undefined
      if (!lead) return
      // The answer restarts the turn with no new user message, so nothing else
      // marks it live until the first token — which can be seconds away.
      applyRun(draft, { type: 'start' })
      markRestartPending(lead)
      if (lead.status === 'waiting_input') setAgentStatus(lead, 'working')
    })
    // Treat an answer as a stream handoff, even when the link still reads
    // open. That is optimistic (set before fetch attaches) and can remain
    // stale after an aborted/suspended socket, which leaves the resumed tokens
    // streaming to no browser until reload. Reattach unconditionally; attach
    // replay covers anything emitted during the handoff.
    get().connectStream()
  },

  stopAgent: async (options) => {
    const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
    if (!sessionId || !isRunLive(get().sessionRun)) return

    try {
      if (!workspace) return
      await postAgentChat(null, sessionId, true, workspace, undefined, undefined, undefined, false, undefined, undefined, options?.keepGoal === true)
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      // Reloads immediately. The interrupt POST only *signals* cancellation, so
      // the trailing `done` can still be seconds away (a cancelled shell tool
      // alone can spend 2s draining stdout plus 5s reaping) — but the reload no
      // longer trusts the stale client-side run state, so it adopts the
      // server's finished turn cleanly instead of racing that `done`.
      await get().loadSession(sessionId, workspace)
    } catch (err) {
      console.warn('stopAgent failed', err)
    }
  },

  connectStream: (options) => {
    const sessionId = get().sessionId
    if (!sessionId) return new AbortController()
    const generation = get()._sessionGeneration

    const previous = get()._abortController
    if (previous) {
      replacedControllers.add(previous)
      previous.abort()
    }
    const abort = new AbortController()
    // One store update: each one re-runs every subscribed selector.
    set((draft) => {
      clearReconnectTimer(draft)
      applyLink(draft, { type: 'open' })
      draft._abortController = abort
      draft._attachReplay = true
      // The global stream may have patched the row while this one was down.
      applyRun(draft, { type: 'row_unmarked' })
      // Every attach replays the accumulated turn text as one snapshot chunk
      // per kind before live events resume, so re-arm the replay guard for all
      // known streams. Without this a reconnect mid-turn doubles the visible
      // text; with it armed *only* here, ordinary deltas that happen to repeat
      // their prefix are no longer mistaken for replays and dropped.
      for (const stream of Object.values(draft.agentStreams)) {
        stream._replayPending = { message: true, thinking: true }
      }
    })

    // Providers can emit dozens of text/tool-output deltas per second. Applying
    // each in its own immer transaction forces the full chat selector/render
    // path to run per token. Coalesce only the append-only delta events into a
    // ~60 fps window; flush synchronously before every structural event so SSE
    // ordering remains exact (e.g. final text before `done`).
    let bufferedDeltas: BufferedSSEDelta[] = []
    let deltaFlushTimer: ReturnType<typeof setTimeout> | null = null
    const flushBufferedDeltas = () => {
      if (deltaFlushTimer !== null) {
        clearTimeout(deltaFlushTimer)
        deltaFlushTimer = null
      }
      if (bufferedDeltas.length === 0) return
      const events = bufferedDeltas
      bufferedDeltas = []
      const current = get()
      if (current.sessionId !== sessionId || current._sessionGeneration !== generation) return
      applySSEDeltaBatch(set, events)
    }
    const queueBufferedDelta = (event: BufferedSSEDelta) => {
      bufferedDeltas.push(event)
      if (deltaFlushTimer === null) {
        deltaFlushTimer = setTimeout(flushBufferedDeltas, 16)
      }
    }
    // A manual reconnect aborts the old fetch. Flush already-received deltas
    // before the replacement stream opens; a session-generation mismatch
    // safely discards them during a session switch.
    abort.signal.addEventListener('abort', flushBufferedDeltas, { once: true })
    // Aborted by anything but a reconnect (a component cleanup, a send that
    // tears the stream down first): it no longer delivers, so stop calling it
    // connected. Otherwise every recovery path that skips an "already
    // connected and working" session left the chat frozen until a reload.
    abort.signal.addEventListener('abort', () => {
      const decision = decideAbort({ replaced: replacedControllers.has(abort), current: get()._abortController === abort })
      if (decision.kind === 'ignore') return
      set((draft) => {
        applyLink(draft, { type: 'close' })
        draft._abortController = null
      })
    }, { once: true })

    // Silence check: a feed attached to a working turn hears the agent status
    // replayed at once, so a feed that stays silent is not delivering (the
    // chat showed a spinning tool card, or nothing, until a reload). Any
    // frame disarms it; a turn start re-arms it (`expectStreamActivity`).
    let watchTimer: ReturnType<typeof setTimeout> | null = null
    const disarmWatch = () => {
      streamWatchClock.clear(watchTimer)
      watchTimer = null
    }
    const armWatch = () => {
      disarmWatch()
      watchTimer = streamWatchClock.set(() => {
        watchTimer = null
        const s = get()
        const decision = decideSilence({
          current: !abort.signal.aborted && s._abortController === abort,
          sameSession: s.sessionId === sessionId && s._sessionGeneration === generation,
          working: isRunLive(s.sessionRun),
          unloading: s._unloading,
        })
        if (decision.kind === 'ignore') return
        void s.resyncStream(`no live update for ${STREAM_SILENCE_MS / 1000}s`)
      }, STREAM_SILENCE_MS)
    }
    abort.signal.addEventListener('abort', disarmWatch, { once: true })
    activeWatch = { abort, arm: armWatch }
    // Attached beside a history load, frames wait for it (see `holdUntil`);
    // so does the silence check, since only the history says the turn runs.
    let phase: AttachPhase = options?.holdUntil ? { kind: 'holding', frames: [] } : { kind: 'delivering' }
    if (phase.kind === 'delivering' && isRunLive(get().sessionRun) && openQuestion(get()) === null) armWatch()

    // Reopening the moment the backend closes is right when the connection was
    // doing something — but a stream that closes having delivered nothing will
    // do it again, so an immediate retry becomes a request storm with no error
    // to trigger the backoff below.
    let receivedAnyEvent = false
    // Once per attach, at the first frame of the step in progress (the
    // replay is in by then): look for rows saved before it that this client
    // never received. A fetch, not a store update.
    let gapChecked = false
    const isSameSession = (s: AgentStore) => s.sessionId === sessionId && s._sessionGeneration === generation
    const scheduleReconnect = () => {
      set((draft) => {
        clearReconnectTimer(draft)
        // Retry quickly for brief Wi-Fi switches, then back off while a
        // mobile device remains offline so background wakeups do not run
        // an unbounded 1.5-second polling loop. Any received SSE event
        // resets the attempt counter.
        const delay = reconnectDelay(draft.streamLink.attempt)
        applyLink(draft, { type: 'back_off' })
        draft._reconnectTimer = setTimeout(() => {
          set((timerDraft) => {
            if (timerDraft._reconnectTimer !== null) timerDraft._reconnectTimer = null
          })
          const s = get()
          const decision = decideReconnectTimer({ sameSession: isSameSession(s), unloading: s._unloading, connected: isLinkOpen(s.streamLink) })
          if (decision.kind === 'ignore') return
          get().connectStream()
        }, delay)
      })
    }

    const onEvent = (type: string, data: unknown) => {
          const current = get()
          // A read() already in flight can resolve with a chunk in the same
          // tick this exact connection was superseded (aborted in favor of a
          // fresh one) for the same session/generation, which the session
          // check alone would not catch. The replacement connection's own
          // attach independently redelivers the same content, so dropping
          // this straggler is safe and avoids double-applying it.
          const decision = decideFrame({
            aborted: abort.signal.aborted,
            sameSession: isSameSession(current),
            unloading: current._unloading,
            type,
          })
          if (decision.kind === 'ignore') return
          receivedAnyEvent = true
          if (lastFrame?.abort === abort) lastFrame.at = Date.now()
          else lastFrame = { abort, at: Date.now() }
          disarmWatch()
          if (!gapChecked && STEP_CONTENT_FRAMES.has(type)) {
            gapChecked = true
            if (isRunLive(current.sessionRun)) void current.fillAttachGap(sessionId)
          }
          if (current.streamLink.attempt > 0 || current._silentStreamAttempts > 0) {
            set((draft) => {
              applyLink(draft, { type: 'frame' })
              draft._silentStreamAttempts = 0
            })
          }
          if (isBufferedSSEDelta(type)) {
            queueBufferedDelta({ type, data: data as Record<string, unknown> })
            return
          }
          flushBufferedDeltas()
          current._handleSSEEvent(type, data)
    }
    const onError = (err: Error) => {
          disarmWatch()
          flushBufferedDeltas()
          abort.signal.removeEventListener('abort', flushBufferedDeltas)
          const current = get()
          const decision = decideStreamError({
            sameSession: isSameSession(current),
            aborted: abort.signal.aborted,
            unloading: current._unloading,
            transient: isTransientNetworkError(err),
            working: isRunLive(current.sessionRun),
            hidden: typeof document !== 'undefined' && document.visibilityState === 'hidden',
            message: err.message,
          })
          if (decision.kind === 'ignore') return
          if (decision.kind === 'back_off') {
            scheduleReconnect()
            return
          }
          if (decision.kind === 'detach') {
            set((draft) => { applyLink(draft, { type: 'close' }) })
            return
          }
          // Nothing reconnects after this, so the run it fed ends with the
          // link: left live, Undo is refused, the spinner stays, and a send
          // would queue behind a turn no link delivers.
          set((draft) => {
            draft.error = decision.message
            applyLink(draft, { type: 'close' })
            applyRun(draft, { type: 'end' })
          })
    }
    const onDone = () => {
          disarmWatch()
          flushBufferedDeltas()
          abort.signal.removeEventListener('abort', flushBufferedDeltas)
          const current = get()
          // The underlying `reader.read()` can resolve with `done: true` in
          // the same tick another caller already superseded this connection
          // (aborted it and opened a fresh one) — session/generation still
          // match since a reconnect never bumps either. Without this check,
          // this belated `done` would reopen *again*, leaving two live
          // connections racing and double-applying every subsequent event
          // until a reload. Mirrors the same guard on `onError` above.
          // If the backend closed the SSE channel while the session is
          // still running (e.g. server restart / idle keepalive timeout),
          // reopen the stream immediately so we don't miss events.
          // A stream that closed having delivered nothing is a stream that
          // will close again — most often the backend has no turn state for
          // this session, so `attach` returns at once. Reopening immediately
          // spins as fast as round trips complete, and a clean close raises
          // no error to reach the backoff in `onError`.
          const decision = decideStreamEnd({
            sameSession: isSameSession(current),
            aborted: abort.signal.aborted,
            working: isRunLive(current.sessionRun),
            unloading: current._unloading,
            receivedAnyEvent,
          })
          if (decision.kind === 'ignore') return
          if (decision.kind === 'reattach') {
            set((draft) => { applyLink(draft, { type: 'close' }) })
            get().connectStream()
            return
          }
          if (decision.kind === 'back_off') {
            scheduleReconnect()
            return
          }
          set((draft) => {
            applyLink(draft, { type: 'close' })
            // Stream closed with the session idle — the row is no longer
            // running. Patch that flag rather than refetching every loaded
            // page of the session list.
            markRowStopped(draft, sessionId)
          })
    }

    if (phase.kind === 'holding' && options?.holdUntil) {
      const release = () => {
        const queued = phase.kind === 'holding' ? phase.frames : []
        phase = { kind: 'delivering' }
        if (abort.signal.aborted) return
        const s = get()
        if (!isSameSession(s)) return
        // Each frame applies as if it arrived now, on the committed history.
        // A `done` commits the live blocks, so the ones the history already
        // holds go first.
        for (const run of queued) run()
        flushBufferedDeltas()
        if (queued.length > 0) get()._alignLiveWithHistory()
        const after = get()
        if (!receivedAnyEvent && isRunLive(after.sessionRun) && openQuestion(after) === null) armWatch()
      }
      void options.holdUntil.then(release, release)
    }
    const hold = (run: () => void) => {
      if (phase.kind === 'holding') phase.frames.push(run)
      else run()
    }

    agentStream(
      sessionId,
      {
        onEvent: (type, data) => {
          if (phase.kind === 'holding' && !abort.signal.aborted) {
            phase.frames.push(() => {
              if (type === 'done') {
                flushBufferedDeltas()
                get()._alignLiveWithHistory()
              }
              onEvent(type, data)
            })
            return
          }
          onEvent(type, data)
        },
        onParseError: (err) => {
          console.warn(err.message)
        },
        onError: (err) => hold(() => onError(err)),
        onDone: () => hold(onDone),
      },
      abort.signal,
      { direct: get()._directStreamSession === sessionId },
    )
    return abort
  },

  streamLiveSince: (since) => {
    const s = get()
    const frame = lastFrame
    if (!isLinkOpen(s.streamLink) || frame === null || frame.abort !== s._abortController) return false
    return !frame.abort.signal.aborted && frame.at >= since
  },

  expectStreamActivity: () => {
    const watch = activeWatch
    if (!watch || watch.abort.signal.aborted || get()._abortController !== watch.abort) return
    watch.arm()
  },

  expectQuestion: (questionId) => {
    const { sessionId, _sessionGeneration: generation } = get()
    if (!sessionId) return
    streamWatchClock.set(() => {
      const s = get()
      if (s.sessionId !== sessionId || s._sessionGeneration !== generation || s._unloading) return
      if (openQuestion(s)?.id === questionId) return
      void s.resyncStream('a question opened but its card never arrived')
    }, QUESTION_GRACE_MS)
  },

  resyncStream: async (reason) => {
    const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
    if (!sessionId) return
    const attempts = get()._silentStreamAttempts + 1
    if (attempts > MAX_SILENT_ATTEMPTS) return
    console.warn(`[agent-stream] ${reason}; reloading session ${sessionId} and reattaching (attempt ${attempts})`)
    set((draft) => {
      draft._silentStreamAttempts = attempts
      // The shared connection keeps failing this session: give it its own.
      if (attempts >= 2) draft._directStreamSession = sessionId
    })
    await get().loadSession(sessionId, workspace)
    const after = get()
    if (after.sessionId !== sessionId || after._sessionGeneration !== generation) return
    if (isRunLive(after.sessionRun)) after.connectStream()
  },

  dismissSetupRequired: () => {
    set((draft) => { draft.setupRequired = null })
  },

  _drainCacheInvalidations: () => {
    const events = get().cacheInvalidations
    if (events.length === 0) return []
    set((draft) => { draft.cacheInvalidations = [] })
    return events
  },

  _handleSSEEvent: createSSEHandler({ set, get }),
})
