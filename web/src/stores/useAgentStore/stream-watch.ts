/**
 * The stream's recovery timers and the resync they call (``resync-state.ts``):
 * the silence check's clock, the grace for a question card, and the reload
 * plus reattach that fixes a feed that went quiet.
 */
import { openQuestion } from './question-state'
import { pageUnloading } from '@/stores/page-life'
import { applyResync, isResyncing } from './resync-state'
import { isRunLive } from './run-state'
import type { AgentStore, StoreGet, StoreSet } from './types'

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

/** Stop the held question-card wait, if any, and drop it from the resync state. */
function cancelQuestionWatch(set: StoreSet, get: StoreGet) {
  const watch = get().streamResync.question
  if (!watch) return
  streamWatchClock.clear(watch.timer)
  set((draft) => { applyResync(draft, { type: 'question_done' }) })
}

/** A switch to another session: stop the held question wait and forget the resync in flight. */
export function resetResync(draft: Pick<AgentStore, 'streamResync'>) {
  const watch = draft.streamResync.question
  if (watch) streamWatchClock.clear(watch.timer)
  applyResync(draft, { type: 'reset' })
}

export function createResyncActions(set: StoreSet, get: StoreGet): Pick<AgentStore, 'expectQuestion' | 'resyncStream'> {
  return {
    expectQuestion: (questionId) => {
      const { sessionId, _sessionGeneration: generation } = get()
      if (!sessionId) return
      // One wait at a time: a newer question replaces the one still pending.
      cancelQuestionWatch(set, get)
      const timer = streamWatchClock.set(() => {
        set((draft) => { applyResync(draft, { type: 'question_done' }) })
        const s = get()
        if (s.sessionId !== sessionId || s._sessionGeneration !== generation || pageUnloading()) return
        if (openQuestion(s)?.id === questionId) return
        void s.resyncStream('a question opened but its card never arrived')
      }, QUESTION_GRACE_MS)
      set((draft) => { applyResync(draft, { type: 'expect_question', watch: { questionId, timer } }) })
    },

    resyncStream: async (reason) => {
      const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
      if (!sessionId) return
      // One reload at a time: a second request while one runs would reload twice.
      if (isResyncing(get(), sessionId)) return
      const attempts = get()._silentStreamAttempts + 1
      if (attempts > MAX_SILENT_ATTEMPTS) return
      console.warn(`[agent-stream] ${reason}; reloading session ${sessionId} and reattaching (attempt ${attempts})`)
      // The reload fetches an open question's card too, so its wait is over.
      cancelQuestionWatch(set, get)
      set((draft) => {
        applyResync(draft, { type: 'resync_start', sessionId })
        draft._silentStreamAttempts = attempts
        // The shared connection keeps failing this session: give it its own.
        if (attempts >= 2) draft._directStreamSession = sessionId
      })
      try {
        await get().loadSession(sessionId, workspace)
      } finally {
        set((draft) => { applyResync(draft, { type: 'resync_end', sessionId }) })
      }
      const after = get()
      if (after.sessionId !== sessionId || after._sessionGeneration !== generation) return
      if (isRunLive(after.sessionRun)) after.connectStream()
    },
  }
}
