/** One speech model on this device, from not here to ready (``useVoiceStore``). */
import { defineMachine } from '@/utils/machine'

export type VoiceModel =
  | { kind: 'absent' }
  | { kind: 'downloading'; received: number }
  | { kind: 'ready' }
  | { kind: 'failed'; message: string }

export type VoiceModelEvent =
  | { type: 'download' }
  | { type: 'progress'; received: number }
  | { type: 'stored' }
  | { type: 'cancel' }
  | { type: 'fail'; message: string }
  | { type: 'remove' }

export const NO_VOICE_MODEL: VoiceModel = { kind: 'absent' }

export const voiceModelMachine = defineMachine<VoiceModel, VoiceModelEvent>('voiceModel', {
  absent: {
    download: () => ({ kind: 'downloading', received: 0 }),
    // Found in storage as the app starts.
    stored: () => ({ kind: 'ready' }),
  },
  downloading: {
    progress: (_state, { received }) => ({ kind: 'downloading', received }),
    stored: () => ({ kind: 'ready' }),
    cancel: () => NO_VOICE_MODEL,
    fail: (_state, { message }) => ({ kind: 'failed', message }),
  },
  ready: {
    remove: () => NO_VOICE_MODEL,
  },
  failed: {
    download: () => ({ kind: 'downloading', received: 0 }),
  },
})
