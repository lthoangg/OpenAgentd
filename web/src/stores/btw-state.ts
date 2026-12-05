import { defineMachine } from '@/utils/machine'

/**
 * The `/btw` answer of a session in this tab (``useBtwStore``). A session
 * starts with none; an ask makes one that streams, then ends once: done,
 * stopped or failed. An ended answer stays as it ended: a Stop that crossed
 * its last event, or a stream that broke after it, changes nothing. Another
 * ask replaces it; handing it over to the stored row (the stream dropped)
 * or clearing the thread leaves none again.
 */
interface BtwAnswerBase {
  /** Server id, known from ``btw_start`` on. */
  id: string | null
  question: string
  text: string
}
export type BtwLive =
  | (BtwAnswerBase & { kind: 'streaming' })
  | (BtwAnswerBase & { kind: 'done' })
  | (BtwAnswerBase & { kind: 'stopped' })
  | (BtwAnswerBase & { kind: 'error'; error: string })

/** What a session holds: no answer in this tab, or one that streams or ended. */
export type BtwAnswer = { kind: 'none' } | BtwLive

/** A session's first value, before any ask. */
export const NO_ANSWER: BtwAnswer = { kind: 'none' }

export type BtwAnswerEvent =
  /** A question was asked: it streams from here, whatever the session held. */
  | { type: 'ask'; question: string }
  /** ``btw_start``: also sent when a retry restarts the answer. */
  | { type: 'start'; id: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; answer: string }
  /** ``btw_error``: the server ended it, with what was written so far. */
  | { type: 'ended'; status: 'error' | 'stopped'; message: string; answer: string }
  /** The request failed here. */
  | { type: 'failed'; message: string }
  /** Stopped from this tab. */
  | { type: 'stop' }
  /** The stream ended without a final event: the stored row takes over. */
  | { type: 'hand_over' }
  /** The thread was deleted. */
  | { type: 'clear' }

export const streamingAnswer = (question: string): BtwLive => ({ kind: 'streaming', id: null, question, text: '' })

const base = ({ id, question, text }: BtwLive): BtwAnswerBase => ({ id, question, text })
// An ended answer keeps how it ended (see above).
const keep = (s: BtwAnswer): BtwAnswer => s
const asked = (_s: BtwAnswer, e: { question: string }): BtwAnswer => streamingAnswer(e.question)
const cleared = (): BtwAnswer => NO_ANSWER
const ENDED = { ask: asked, stop: keep, failed: keep, hand_over: keep, clear: cleared }

export const btwAnswerMachine = defineMachine<BtwAnswer, BtwAnswerEvent>('btw answer', {
  none: {
    ask: asked,
    // The thread was cleared, or the answer handed over, while a late event
    // of the stream that made it was still on its way.
    start: keep,
    delta: keep,
    done: keep,
    ended: keep,
    failed: keep,
    stop: keep,
    hand_over: keep,
    clear: keep,
  },
  streaming: {
    ask: asked,
    start: (s, e) => ({ ...s, id: e.id, text: '' }),
    delta: (s, e) => ({ ...s, text: s.text + e.text }),
    done: (s, e) => ({ ...base(s), kind: 'done', text: e.answer }),
    ended: (s, e) =>
      e.status === 'error'
        ? { ...base(s), kind: 'error', text: e.answer, error: e.message }
        : { ...base(s), kind: 'stopped', text: e.answer },
    failed: (s, e) => ({ ...base(s), kind: 'error', error: e.message }),
    stop: (s) => ({ ...base(s), kind: 'stopped' }),
    hand_over: cleared,
    clear: cleared,
  },
  done: ENDED,
  stopped: ENDED,
  error: ENDED,
})

export const btwErrorOf = (live: BtwLive): string | null => (live.kind === 'error' ? live.error : null)

/** The answer to show: one is held (streaming or ended), as opposed to none. */
export const liveOf = (answer: BtwAnswer): BtwLive | null => (answer.kind === 'none' ? null : answer)
