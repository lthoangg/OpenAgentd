/**
 * Voice input on this device: the languages added, the one spoken and the
 * microphone (kept in localStorage), and which speech models are here (read
 * from ``utils/voice/model-store``). Nothing downloads before ``add``. A
 * model file can hold languages nobody asked for: only added ones are offered
 * while talking, and one whose file is here already is added without a download.
 */
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

import { downloadModel } from '@/api/voice-models'
import { removeModel, storedModels, storeModel } from '@/utils/voice/model-store'
import { LANGUAGES, VAD, voiceLanguage, type ModelFile, type VoiceLanguage } from '@/utils/voice/models'
import { NO_VOICE_MODEL, voiceModelMachine, type VoiceModel, type VoiceModelEvent } from './voice-model-state'

export const VOICE_STORAGE_KEY = 'oa.voice.v1'

interface VoiceState {
  /** The codes the user added, in that order. */
  languages: readonly string[]
  /** The one spoken now; null until one was added. */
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
  /** Read storage again: the system cleared a model while the app ran. */
  recheck: () => Promise<void>
  /** Offer ``language`` while talking, downloading its model when it is not here. */
  add: (language: VoiceLanguage) => Promise<void>
  cancelDownload: (language: VoiceLanguage) => void
  remove: (language: VoiceLanguage) => Promise<void>
}

/** By file name, with every language asked for while it comes. */
const downloads = new Map<string, { controller: AbortController; wanted: VoiceLanguage[] }>()
let loading: Promise<void> | null = null

/** The files that can be used: without the speech detector, none can. */
async function usableModels(): Promise<string[]> {
  const names = await storedModels()
  return names.includes(VAD.name) ? names : []
}

export function modelState(models: VoiceState['voiceModels'], model: ModelFile): VoiceModel {
  return models[model.name] ?? NO_VOICE_MODEL
}

/** What ``language`` needs, the speech detector included: one figure, before it is here and after. */
export function languageBytes(language: VoiceLanguage): number {
  return language.model.bytes + VAD.bytes
}

/** What downloading ``language`` takes now: the speech detector comes with the first. */
export function downloadBytes(models: VoiceState['voiceModels'], language: VoiceLanguage): number {
  return language.model.bytes + (modelState(models, VAD).kind === 'ready' ? 0 : VAD.bytes)
}

/** The languages that can be spoken now: added, with their model here. */
export function readyLanguages({ languages, voiceModels }: Pick<VoiceState, 'languages' | 'voiceModels'>): VoiceLanguage[] {
  if (modelState(voiceModels, VAD).kind !== 'ready') return []
  return languages.flatMap((code) => voiceLanguage(code) ?? []).filter(({ model }) => modelState(voiceModels, model).kind === 'ready')
}

export const useVoiceStore = create<VoiceState>()(persist((set, get) => {
  const move = (model: ModelFile, event: VoiceModelEvent) => {
    set(({ voiceModels }) => ({
      voiceModels: { ...voiceModels, [model.name]: voiceModelMachine.transition(modelState(voiceModels, model), event) },
    }))
  }
  /** Offer it, and speak it when nothing else can be spoken. */
  const offer = ({ code }: VoiceLanguage) => {
    set(({ languages }) => (languages.includes(code) ? {} : { languages: [...languages, code] }))
    speakOne()
  }
  /** Keep the language in use while it can be spoken, else take the first that can. */
  const speakOne = () => {
    const ready = readyLanguages(get())
    if (!ready.some(({ code }) => code === get().language)) set({ language: ready[0]?.code ?? null })
  }
  return {
    languages: [],
    language: null,
    microphone: null,
    voiceModels: {},
    loaded: false,
    setLanguage: (language) => set({ language }),
    setMicrophone: (microphone) => set({ microphone }),

    load: () => {
      loading ??= usableModels().then((names) => {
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

    recheck: async () => {
      const names = await usableModels().catch((): string[] => [])
      for (const model of new Set([VAD, ...LANGUAGES.map((language) => language.model)])) {
        if (!names.includes(model.name) && modelState(get().voiceModels, model).kind === 'ready') move(model, { type: 'remove' })
      }
      speakOne()
    },

    add: async (language) => {
      const { model } = language
      await get().load()
      if (modelState(get().voiceModels, model).kind === 'ready' && modelState(get().voiceModels, VAD).kind === 'ready') {
        offer(language)
        return
      }
      const download: VoiceModelEvent = { type: 'download', total: downloadBytes(get().voiceModels, language) }
      if (!voiceModelMachine.can(modelState(get().voiceModels, model), download)) {
        downloads.get(model.name)?.wanted.push(language)
        return
      }
      const controller = new AbortController()
      const wanted = [language]
      downloads.set(model.name, { controller, wanted })
      move(model, download)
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
        wanted.forEach(offer)
        // Ask the browser not to clear the models when space runs low; a refusal changes nothing.
        void navigator.storage?.persist?.().catch(() => undefined)
      } catch (error) {
        if (!controller.signal.aborted) move(model, { type: 'fail', message: failure(error) })
      } finally {
        if (downloads.get(model.name)?.controller === controller) downloads.delete(model.name)
      }
    },

    cancelDownload: ({ model }) => {
      if (!voiceModelMachine.can(modelState(get().voiceModels, model), { type: 'cancel' })) return
      downloads.get(model.name)?.controller.abort()
      move(model, { type: 'cancel' })
    },

    remove: async ({ code }) => {
      set(({ languages }) => ({ languages: languages.filter((other) => other !== code) }))
      speakOne()
      // Files go with the last language that needs them, the speech detector with the last of all,
      // one still downloading included.
      const needed = new Set([...get().languages.flatMap((other) => [voiceLanguage(other)?.model, VAD]), ...(downloads.size > 0 ? [VAD] : [])])
      for (const model of new Set([VAD, ...LANGUAGES.map((language) => language.model)])) {
        if (needed.has(model) || !voiceModelMachine.can(modelState(get().voiceModels, model), { type: 'remove' })) continue
        await removeModel(model.name)
        move(model, { type: 'remove' })
      }
    },
  }
}, {
  name: VOICE_STORAGE_KEY,
  storage: createJSONStorage(() => localStorage),
  partialize: ({ languages, language, microphone }) => ({ languages, language, microphone }),
}))

function failure(error: unknown): string {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return 'Not enough space on this device'
  // What fetch throws when it reaches nothing, in each browser's own words.
  if (error instanceof TypeError) return "Couldn't reach the download. Check the connection"
  return error instanceof Error ? error.message : 'The download failed'
}
