/**
 * Voice input on this device: the language and microphone picked (kept in
 * localStorage) and which speech models are here (read from
 * ``utils/voice/model-store``). Nothing downloads before ``download``.
 */
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

import { downloadModel } from '@/api/voice-models'
import { removeModel, storedModels, storeModel } from '@/utils/voice/model-store'
import { LANGUAGES, VAD, type ModelFile, type VoiceLanguage } from '@/utils/voice/models'
import { NO_VOICE_MODEL, voiceModelMachine, type VoiceModel, type VoiceModelEvent } from './voice-model-state'

export const VOICE_STORAGE_KEY = 'oa.voice.v1'

interface VoiceState {
  /** The code spoken now; null until a language was downloaded. */
  language: string | null
  /** A microphone's device id; null for the system's own choice. */
  microphone: string | null
  /** By file name; one not listed is absent. */
  voiceModels: Readonly<Record<string, VoiceModel>>
  /** ``voiceModels`` was read from storage. */
  loaded: boolean
  setLanguage: (code: string) => void
  setMicrophone: (deviceId: string | null) => void
  load: () => Promise<void>
  download: (language: VoiceLanguage) => Promise<void>
  cancelDownload: (language: VoiceLanguage) => void
  remove: (language: VoiceLanguage) => Promise<void>
}

const downloads = new Map<string, AbortController>()
let loading: Promise<void> | null = null

export function modelState(models: VoiceState['voiceModels'], model: ModelFile): VoiceModel {
  return models[model.name] ?? NO_VOICE_MODEL
}

/** What downloading ``language`` takes now: the speech detector comes with the first. */
export function downloadBytes(models: VoiceState['voiceModels'], language: VoiceLanguage): number {
  return language.model.bytes + (modelState(models, VAD).kind === 'ready' ? 0 : VAD.bytes)
}

/** The languages that can be spoken now. */
export function readyLanguages(models: VoiceState['voiceModels']): VoiceLanguage[] {
  if (modelState(models, VAD).kind !== 'ready') return []
  return LANGUAGES.filter(({ model }) => modelState(models, model).kind === 'ready')
}

export const useVoiceStore = create<VoiceState>()(persist((set, get) => {
  const move = (model: ModelFile, event: VoiceModelEvent) => {
    set(({ voiceModels }) => ({
      voiceModels: { ...voiceModels, [model.name]: voiceModelMachine.transition(modelState(voiceModels, model), event) },
    }))
  }
  return {
    language: null,
    microphone: null,
    voiceModels: {},
    loaded: false,
    setLanguage: (language) => set({ language }),
    setMicrophone: (microphone) => set({ microphone }),

    load: () => {
      loading ??= storedModels().then((names) => {
        for (const model of new Set([VAD, ...LANGUAGES.map((language) => language.model)])) {
          if (names.includes(model.name) && modelState(get().voiceModels, model).kind === 'absent') move(model, { type: 'stored' })
        }
        set({ loaded: true })
      }).catch(() => {
        // No storage (a private window): voice stays offered, and a download says what failed.
        loading = null
        set({ loaded: true })
      })
      return loading
    },

    download: async (language) => {
      const { model } = language
      await get().load()
      if (!voiceModelMachine.can(modelState(get().voiceModels, model), { type: 'download' })) return
      const controller = new AbortController()
      downloads.set(model.name, controller)
      move(model, { type: 'download' })
      try {
        let done = 0
        for (const part of modelState(get().voiceModels, VAD).kind === 'ready' ? [model] : [VAD, model]) {
          const data = await downloadModel(part, (received) => {
            if (!controller.signal.aborted) move(model, { type: 'progress', received: done + received })
          }, controller.signal)
          await storeModel(part, data)
          // Two first downloads at once both bring the detector: the second changes nothing.
          if (part === VAD && modelState(get().voiceModels, VAD).kind === 'absent') move(VAD, { type: 'stored' })
          done += part.bytes
        }
        if (controller.signal.aborted) {
          await removeModel(model.name)
          return
        }
        move(model, { type: 'stored' })
        const spoken = LANGUAGES.find(({ code }) => code === get().language)
        if (!spoken || modelState(get().voiceModels, spoken.model).kind !== 'ready') set({ language: language.code })
        // Ask the browser not to clear the models when space runs low; a refusal changes nothing.
        void navigator.storage?.persist?.().catch(() => undefined)
      } catch (error) {
        if (!controller.signal.aborted) move(model, { type: 'fail', message: failure(error) })
      } finally {
        if (downloads.get(model.name) === controller) downloads.delete(model.name)
      }
    },

    cancelDownload: ({ model }) => {
      if (!voiceModelMachine.can(modelState(get().voiceModels, model), { type: 'cancel' })) return
      downloads.get(model.name)?.abort()
      move(model, { type: 'cancel' })
    },

    remove: async ({ model }) => {
      if (!voiceModelMachine.can(modelState(get().voiceModels, model), { type: 'remove' })) return
      await removeModel(model.name)
      move(model, { type: 'remove' })
      const { language, voiceModels } = get()
      const spoken = LANGUAGES.find(({ code }) => code === language)
      if (spoken?.model === model) set({ language: readyLanguages(voiceModels)[0]?.code ?? null })
    },
  }
}, {
  name: VOICE_STORAGE_KEY,
  storage: createJSONStorage(() => localStorage),
  partialize: ({ language, microphone }) => ({ language, microphone }),
}))

function failure(error: unknown): string {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return 'Not enough space on this device'
  // What fetch throws when it reaches nothing, in each browser's own words.
  if (error instanceof TypeError) return 'Could not reach the download. Check the connection'
  return error instanceof Error ? error.message : 'The download failed'
}
