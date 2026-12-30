import { beforeEach, describe, expect, it, mock } from 'bun:test'

const files = new Map<string, Blob>()
let storageFails: Error | null = null
mock.module('@/utils/voice/model-store', () => ({
  storedModels: async () => { if (storageFails) throw storageFails; return [...files.keys()] },
  storeModel: async (model: { name: string }, data: Blob) => { if (storageFails) throw storageFails; files.set(model.name, data) },
  removeModel: async (name: string) => { files.delete(name) },
  readModel: async () => null,
  gunzip: async (data: Blob) => data.arrayBuffer(),
}))

type Download = { name: string; progress: (received: number) => void; finish: () => void; fail: (error: Error) => void }
let open: Download[] = []
mock.module('@/api/voice-models', () => ({
  fetchSpeechEngine: async () => new ArrayBuffer(0),
  downloadModel: (model: { name: string }, progress: (received: number) => void, signal: AbortSignal) => new Promise<Blob>((resolve, reject) => {
    open.push({ name: model.name, progress, finish: () => resolve(new Blob()), fail: reject })
    signal.addEventListener('abort', () => reject(signal.reason))
  }),
}))

const { downloadBytes, modelState, readyLanguages, useVoiceStore } = await import('@/stores/useVoiceStore')
const { VAD, voiceLanguage } = await import('@/utils/voice/models')

const english = voiceLanguage('en')!
const vietnamese = voiceLanguage('vi')!
const state = () => useVoiceStore.getState()
const kind = (language = english) => modelState(state().voiceModels, language.model).kind
/** Let the store's awaits run until it asks for the next file. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  files.clear()
  open = []
  storageFails = null
  useVoiceStore.setState({ languages: [], language: null, microphone: null, voiceModels: {}, loaded: false })
})

describe('voice models', () => {
  it('brings the speech detector with the first language and picks that language', async () => {
    const done = state().add(english)
    await settle()
    expect(open.map(({ name }) => name)).toEqual([VAD.name])
    open[0]!.finish()
    await settle()
    open[1]!.progress(1000)
    expect(modelState(state().voiceModels, english.model)).toEqual({ kind: 'downloading', received: VAD.bytes + 1000, total: VAD.bytes + english.model.bytes })
    open[1]!.finish()
    await done
    expect(kind()).toBe('ready')
    expect(state().language).toBe('en')
    expect([...files.keys()]).toEqual([VAD.name, english.model.name])
    expect(downloadBytes(state().voiceModels, vietnamese)).toBe(vietnamese.model.bytes)
  })

  it('keeps the language in use when another is downloaded', async () => {
    useVoiceStore.setState({ languages: ['en'], language: 'en', voiceModels: { [VAD.name]: { kind: 'ready' }, [english.model.name]: { kind: 'ready' } } })
    const done = state().add(vietnamese)
    await settle()
    open[0]!.finish()
    await done
    expect(state().language).toBe('en')
    // English's file holds Russian too, but nobody asked for it.
    expect(readyLanguages(state()).map(({ code }) => code)).toEqual(['en', 'vi'])
  })

  it('goes back to absent when cancelled, and can start again', async () => {
    const done = state().add(english)
    await settle()
    state().cancelDownload(english)
    await done
    expect(kind()).toBe('absent')
    expect(files.size).toBe(0)
    void state().add(english)
    await settle()
    expect(kind()).toBe('downloading')
    state().cancelDownload(english)
  })

  it('says a lost connection in words and offers another try', async () => {
    const done = state().add(english)
    await settle()
    open[0]!.fail(new TypeError('Load failed'))
    await done
    expect(modelState(state().voiceModels, english.model)).toEqual({ kind: 'failed', message: "Couldn't reach the download. Check the connection" })
    void state().add(english)
    await settle()
    expect(kind()).toBe('downloading')
    state().cancelDownload(english)
  })

  it('adds a language whose file is here without a download, and keeps the file while one needs it', async () => {
    const russian = voiceLanguage('ru')!
    files.set(VAD.name, new Blob()).set(english.model.name, new Blob())
    useVoiceStore.setState({ languages: ['en'], language: 'en', voiceModels: { [VAD.name]: { kind: 'ready' }, [english.model.name]: { kind: 'ready' } } })
    await state().add(russian)
    expect(open).toEqual([])
    await state().remove(english)
    expect(state().language).toBe('ru')
    expect(kind()).toBe('ready')
    await state().remove(russian)
    expect(state().language).toBeNull()
    expect(files.size).toBe(0)
  })

  it('offers the download again when the system cleared the storage', async () => {
    useVoiceStore.setState({ languages: ['en'], language: 'en', voiceModels: { [VAD.name]: { kind: 'ready' }, [english.model.name]: { kind: 'ready' } } })
    await state().recheck()
    expect(kind()).toBe('absent')
    expect(readyLanguages(state())).toEqual([])
  })

  it('offers a whole download when only the speech detector is gone', async () => {
    files.set(english.model.name, new Blob())
    useVoiceStore.setState({ languages: ['en'], language: 'en', voiceModels: { [VAD.name]: { kind: 'ready' }, [english.model.name]: { kind: 'ready' } } })
    await state().recheck()
    expect(kind()).toBe('absent')
    void state().add(english)
    await settle()
    expect(open.map(({ name }) => name)).toEqual([VAD.name])
    state().cancelDownload(english)
  })

  it('keeps the speech detector for a language still downloading when the last other one goes', async () => {
    files.set(VAD.name, new Blob()).set(english.model.name, new Blob())
    useVoiceStore.setState({ languages: ['en'], language: 'en', voiceModels: { [VAD.name]: { kind: 'ready' }, [english.model.name]: { kind: 'ready' } } })
    const done = state().add(vietnamese)
    await settle()
    await state().remove(english)
    open[0]!.finish()
    await done
    expect(readyLanguages(state()).map(({ code }) => code)).toEqual(['vi'])
    expect(state().language).toBe('vi')
  })

  it('adds every language asked for while their shared file downloads', async () => {
    const done = state().add(english)
    await settle()
    await state().add(voiceLanguage('ru')!)
    open[0]!.finish()
    await settle()
    open[1]!.finish()
    await done
    expect(readyLanguages(state()).map(({ code }) => code)).toEqual(['en', 'ru'])
  })
})
