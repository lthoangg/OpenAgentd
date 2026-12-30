/** One speech model on this device, from not here to ready (``useVoiceStore``). */
import { defineMachine } from '@/utils/machine'

export type VoiceModel =
  | { kind: 'absent' }
  /** ``total`` is set at the start: the speech detector it brings is here before the model is. */
  | { kind: 'downloading'; received: number; total: number }
  | { kind: 'ready' }
  | { kind: 'failed'; message: string }

export type VoiceModelEvent =
  | { type: 'download'; total: number }
  | { type: 'progress'; received: number }
  | { type: 'stored' }
  | { type: 'cancel' }
  | { type: 'fail'; message: string }
  | { type: 'remove' }

export const NO_VOICE_MODEL: VoiceModel = { kind: 'absent' }

export const voiceModelMachine = defineMachine<VoiceModel, VoiceModelEvent>('voiceModel', {
  absent: {
    download: (_state, { total }) => ({ kind: 'downloading', received: 0, total }),
    // Found in storage as the app starts.
    stored: () => ({ kind: 'ready' }),
  },
  downloading: {
    progress: ({ total }, { received }) => ({ kind: 'downloading', received, total }),
    stored: () => ({ kind: 'ready' }),
    cancel: () => NO_VOICE_MODEL,
    fail: (_state, { message }) => ({ kind: 'failed', message }),
  },
  ready: {
    remove: () => NO_VOICE_MODEL,
  },
  failed: {
    download: (_state, { total }) => ({ kind: 'downloading', received: 0, total }),
  },
})
