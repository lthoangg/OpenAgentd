/**
 * One dictation, from the click on the microphone to the last word
 * (``InputComposer/useDictation``). ``starting`` lasts until the model is
 * loaded and sound comes in; sound is kept meanwhile. ``finishing`` is the engine settling the
 * last words with the microphone already off; its ``send`` is how the
 * message goes out after them (a delivery), when Send ended the speech.
 */
import { defineMachine } from '@/utils/machine'

/** Why the microphone or the engine could not run; ``VoiceCard`` words each. */
export type VoiceFailure = 'insecure' | 'unsupported' | 'denied' | 'no-microphone' | 'busy' | 'silent' | 'slow-model' | 'engine'

export type DictationState =
  | { kind: 'off' }
  | { kind: 'starting' }
  | { kind: 'listening'; since: number }
  /** ``since`` is null when the speech was over before the model was loaded. */
  | { kind: 'finishing'; since: number | null; send: string | null }
  | { kind: 'failed'; reason: VoiceFailure }

export type DictationEvent =
  | { type: 'start' }
  | { type: 'live'; at: number }
  | { type: 'finish'; send: string | null }
  | { type: 'done' }
  | { type: 'cancel' }
  | { type: 'fail'; reason: VoiceFailure }
  | { type: 'dismiss' }

export const DICTATION_OFF: DictationState = { kind: 'off' }

const failed = (_state: DictationState, { reason }: { reason: VoiceFailure }): DictationState => ({ kind: 'failed', reason })
const off = (): DictationState => DICTATION_OFF

export const dictationMachine = defineMachine<DictationState, DictationEvent>('dictationRun', {
  off: {
    start: () => ({ kind: 'starting' }),
  },
  starting: {
    live: (_state, { at }) => ({ kind: 'listening', since: at }),
    finish: (_state, { send }) => ({ kind: 'finishing', since: null, send }),
    cancel: off,
    fail: failed,
  },
  listening: {
    finish: ({ since }, { send }) => ({ kind: 'finishing', since, send }),
    cancel: off,
    fail: failed,
  },
  finishing: {
    // Send pressed while the last words settle: they go out with it.
    finish: (state, { send }) => ({ ...state, send: send ?? state.send }),
    done: off,
    cancel: off,
    fail: failed,
  },
  failed: {
    start: () => ({ kind: 'starting' }),
    dismiss: off,
  },
})

/** The microphone is on, or about to be. */
export function isDictating(state: DictationState): boolean {
  return state.kind === 'starting' || state.kind === 'listening' || state.kind === 'finishing'
}

/** The listening control stands in the button's place: not while the model still loads. */
export function showsListening(state: DictationState): boolean {
  return state.kind === 'listening' || (state.kind === 'finishing' && state.since !== null)
}

export function stepDictation(state: DictationState, event: DictationEvent): DictationState {
  return dictationMachine.transition(state, event)
}
