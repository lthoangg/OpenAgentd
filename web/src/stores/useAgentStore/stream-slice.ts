import type { StateCreator } from 'zustand'
import { postAgentChat, postAgentCommand, agentStream } from '@/api/client'
import { pageUnloading } from '@/stores/page-life'
import { useToastStore } from '@/stores/useToastStore'
import { NO_FAILURES, applyFailure } from './failure-state'
import { NO_QUESTION, applyQuestionResolution, openQuestion } from './question-state'
import { applyRevert } from './revert-state'
import { RUN_IDLE, applyRun, canRequestStop, isRunLive, markRowStopped, setAgentStatus } from './run-state'
import { LINK_CLOSED, applyLink, isLinkOpen } from './link-state'
import { RESYNC_IDLE } from './resync-state'
import { STREAM_SILENCE_MS, createResyncActions, streamWatchClock } from './stream-watch'
import { REPLAY_SETTLED, applyReplay } from './replay-state'
import { actionError } from './helpers'
import { applySSEDeltaBatch, isBufferedSSEDelta, type BufferedSSEDelta } from './sse-content'
import { createDeltaFlush } from './delta-flush'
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
import type { ContentBlock } from '@/api/types'
import type { AgentError, AgentStore } from './types'

export function clearReconnectTimer(state: Pick<AgentStore, '_reconnectTimer'>) {
  if (state._reconnectTimer !== null) {
    clearTimeout(state._reconnectTimer)
    state._reconnectTimer = null
  }
}

/** The marks of a run that stopped on a provider's error; a retry is past them. */
const isStopMark = (block: ContentBlock) =>
  block.type === 'provider_status' && (block.extra?.status === 'error' || block.extra?.status === 'exhausted')

/** Controllers `connectStream` aborted to replace them; their stream lives on as the new one. */
const replacedControllers = new WeakSet<AbortController>()

/** Frames of the step in progress: the first one after an attach ends its replay. */
const STEP_CONTENT_FRAMES = new Set(['message', 'thinking', 'tool_call', 'tool_start', 'tool_output_delta', 'tool_end'])

/** The live connection's silence check, so a turn start can re-arm it. */
let activeWatch: { abort: AbortController; arm: () => void } | null = null

/** When the live connection last delivered a frame (no store update per frame). */
let lastFrame: { abort: AbortController; at: number } | null = null

export type StreamSlice = Pick<
  AgentStore,
  | 'agentStreams'
  | 'sessionRun'
  | 'questionCard'
  | 'resolvedQuestions'
  | 'streamLink'
  | 'streamResync'
  | 'streamReplay'
  | 'failureSlots'
  | 'setupRequired'
  | '_abortController'
  | '_reconnectTimer'
  | '_silentStreamAttempts'
  | '_directStreamSession'
  | 'cacheInvalidations'
  | 'compactAgent'
  | 'retryRun'
  | 'stopAgent'
  | 'connectStream'
  | 'disconnect'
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
  streamResync: RESYNC_IDLE,
  streamReplay: REPLAY_SETTLED,
  failureSlots: NO_FAILURES,
  setupRequired: null,
  _abortController: null,
  _reconnectTimer: null,
  _silentStreamAttempts: 0,
  _directStreamSession: null,
  cacheInvalidations: [],

  compactAgent: async () => {
    const { sessionId, _sessionGeneration: generation } = get()
    if (!sessionId) {
      set((draft) => { applyFailure(draft, 'run', { type: 'fail', error: 'No active session to compact' }) })
      return
    }

    try {
      const submittedAt = Date.now()
      set((draft) => {
        applyRun(draft, { type: 'start' })
        applyFailure(draft, 'run', { type: 'clear' })
        applyRun(draft, { type: 'mark_turn', at: submittedAt })
      })
      await postAgentCommand('compact', sessionId)
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      set((draft) => {
        applyRevert(draft, { type: 'clear' })
      })
      get().connectStream()
    } catch (err) {
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      set((draft) => {
        applyFailure(draft, 'run', { type: 'fail', error: err instanceof Error ? err.message : "Couldn't compact" })
        applyRun(draft, { type: 'end' })
      })
    }
  },

  retryRun: async () => {
    const { sessionId, leadName, _sessionGeneration: generation } = get()
    if (!sessionId || isRunLive(get().sessionRun)) return
    const stopped = leadName ? get().agentStreams[leadName] : undefined
    const current = () => get().sessionId === sessionId && get()._sessionGeneration === generation
    const putBack = (error?: AgentError) => {
      if (!current()) return
      set((draft) => {
        const lead = leadName ? draft.agentStreams[leadName] : undefined
        if (lead && stopped) {
          lead.blocks = stopped.blocks
          setAgentStatus(lead, 'error', stopped.lastError)
        }
        applyRun(draft, { type: 'end' })
        if (error) applyFailure(draft, 'run', { type: 'fail', error })
      })
    }

    set((draft) => {
      applyRun(draft, { type: 'start' })
      applyFailure(draft, 'run', { type: 'clear' })
      applyFailure(draft, 'stream', { type: 'clear' })
      const lead = leadName ? draft.agentStreams[leadName] : undefined
      if (!lead) return
      // Left in, it would also hide the same error if the retry meets it again.
      lead.blocks = lead.blocks.filter((block) => !isStopMark(block))
      setAgentStatus(lead, 'working')
      applyRun(draft, { type: 'restart', atBlocks: lead.currentBlocks.length })
    })
    try {
      // The server runs on the saved model, and a switch made just before may
      // still be on its way: save it again and wait. A refusal has its own toast.
      const { runSettingsState, sessionModel, sessionThinkingLevel, sessionCredentialId } = get()
      if (runSettingsState.kind === 'saving') {
        const saved = await get().setSessionRunSettings({ model: sessionModel, thinkingLevel: sessionThinkingLevel, credentialId: sessionCredentialId })
        if (!saved) return putBack()
      }
      await postAgentCommand('continue', sessionId)
      if (!current()) return
      set((draft) => { applyRevert(draft, { type: 'clear' }) })
      get().connectStream()
    } catch (err) {
      putBack(actionError("Couldn't retry", err))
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
      applyRun(draft, { type: 'restart', atBlocks: lead.currentBlocks.length })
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
    const target = options?.target
    if (target && target.generation !== generation) {
      // Another session was opened since: stop the one it was pressed in, and leave the view alone.
      if (!target.sessionId || !target.workspace) return
      try {
        await postAgentChat(null, target.sessionId, true, target.workspace, undefined, undefined, undefined, undefined, options?.keepGoal === true)
      } catch (err) {
        useToastStore.getState().push({ tone: 'error', title: "Couldn't stop the agent", description: err instanceof Error ? err.message : undefined })
      }
      return
    }
    // Nothing runs, or an interrupt is already in flight: a second click sends nothing.
    if (!sessionId || !canRequestStop(get().sessionRun)) return
    const current = () => get().sessionId === sessionId && get()._sessionGeneration === generation
    const fail = (message: string) => {
      if (!current()) return
      set((draft) => {
        applyRun(draft, { type: 'stop_failed', message })
        applyFailure(draft, 'run', { type: 'fail', error: { title: "Couldn't stop", message } })
      })
    }

    set((draft) => {
      applyRun(draft, { type: 'stop_requested' })
      applyFailure(draft, 'run', { type: 'clear' })
    })
    try {
      if (!workspace) {
        fail('No workspace for this session')
        return
      }
      await postAgentChat(null, sessionId, true, workspace, undefined, undefined, undefined, undefined, options?.keepGoal === true)
      if (!current()) return
      // Reloads immediately. The interrupt POST only *signals* cancellation, so
      // the trailing `done` can still be seconds away (a cancelled shell tool
      // alone can spend 2s draining stdout plus 5s reaping) — but the reload no
      // longer trusts the stale client-side run state, so it adopts the
      // server's finished turn cleanly instead of racing that `done`.
      await get().loadSession(sessionId, workspace)
      // The server says the turn still runs: the interrupt is over, Stop is open again.
      if (current()) set((draft) => { applyRun(draft, { type: 'stop_settled' }) })
    } catch (err) {
      console.warn('stopAgent failed', err)
      fail(err instanceof Error ? err.message : "Couldn't stop the agent")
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
      applyReplay(draft, { type: 'attach' })
      // The global stream may have patched the row while this one was down.
      applyRun(draft, { type: 'row_unmarked' })
      // Every attach replays the accumulated turn text as one snapshot chunk
      // per kind before live events resume, so the attach re-arms the replay
      // for every agent. Without this a reconnect mid-turn doubles the visible
      // text; with it armed *only* here, ordinary deltas that happen to repeat
      // their prefix are no longer mistaken for replays and dropped.
    })

    // Providers can emit dozens of text/tool-output deltas per second. Applying
    // each in its own immer transaction forces the full chat selector/render
    // path to run per token. Coalesce only the append-only delta events and
    // apply them on animation frames (`delta-flush`); flush synchronously
    // before every structural event so SSE ordering remains exact (e.g. final
    // text before `done`).
    let bufferedDeltas: BufferedSSEDelta[] = []
    const deltaFlush = createDeltaFlush(() => {
      if (bufferedDeltas.length === 0) return
      const events = bufferedDeltas
      bufferedDeltas = []
      const current = get()
      if (current.sessionId !== sessionId || current._sessionGeneration !== generation) return
      applySSEDeltaBatch(set, events)
    })
    const flushBufferedDeltas = () => deltaFlush.now()
    const queueBufferedDelta = (event: BufferedSSEDelta) => {
      bufferedDeltas.push(event)
      deltaFlush.queued(typeof event.data.text === 'string' ? event.data.text.length : 0)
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
          unloading: pageUnloading(),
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
          const decision = decideReconnectTimer({ sameSession: isSameSession(s), unloading: pageUnloading(), connected: isLinkOpen(s.streamLink) })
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
            unloading: pageUnloading(),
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
            unloading: pageUnloading(),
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
            applyFailure(draft, 'stream', { type: 'fail', error: decision.message })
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
            unloading: pageUnloading(),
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

  disconnect: () => {
    // The abort listener `connectStream` registered closes the link as well;
    // this covers a controller that was set without one.
    get()._abortController?.abort()
    set((draft) => {
      clearReconnectTimer(draft)
      applyLink(draft, { type: 'close' })
      draft._abortController = null
    })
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

  ...createResyncActions(set, get),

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
