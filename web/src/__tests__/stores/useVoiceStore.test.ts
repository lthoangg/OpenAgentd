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
  useVoiceStore.setState({ language: null, microphone: null, voiceModels: {}, loaded: false })
})

describe('voice models', () => {
  it('brings the speech detector with the first language and picks that language', async () => {
    const done = state().download(english)
    await settle()
    expect(open.map(({ name }) => name)).toEqual([VAD.name])
    open[0]!.finish()
    await settle()
    open[1]!.progress(1000)
    expect(modelState(state().voiceModels, english.model)).toEqual({ kind: 'downloading', received: VAD.bytes + 1000 })
    open[1]!.finish()
    await done
    expect(kind()).toBe('ready')
    expect(state().language).toBe('en')
    expect([...files.keys()]).toEqual([VAD.name, english.model.name])
    expect(downloadBytes(state().voiceModels, vietnamese)).toBe(vietnamese.model.bytes)
  })

  it('keeps the language in use when another is downloaded', async () => {
    useVoiceStore.setState({ language: 'en', voiceModels: { [VAD.name]: { kind: 'ready' }, [english.model.name]: { kind: 'ready' } } })
    const done = state().download(vietnamese)
    await settle()
    open[0]!.finish()
    await done
    expect(state().language).toBe('en')
    expect(readyLanguages(state().voiceModels).map(({ code }) => code)).toEqual(expect.arrayContaining(['en', 'vi']))
  })

  it('goes back to absent when cancelled, and can start again', async () => {
    const done = state().download(english)
    await settle()
    state().cancelDownload(english)
    await done
    expect(kind()).toBe('absent')
    expect(files.size).toBe(0)
    void state().download(english)
    await settle()
    expect(kind()).toBe('downloading')
    state().cancelDownload(english)
  })

  it('says a lost connection in words and offers another try', async () => {
    const done = state().download(english)
    await settle()
    open[0]!.fail(new TypeError('Load failed'))
    await done
    expect(modelState(state().voiceModels, english.model)).toEqual({ kind: 'failed', message: 'Could not reach the download. Check the connection' })
    void state().download(english)
    await settle()
    expect(kind()).toBe('downloading')
    state().cancelDownload(english)
  })

  it('moves to another ready language when the one in use is removed', async () => {
    useVoiceStore.setState({ language: 'en', voiceModels: { [VAD.name]: { kind: 'ready' }, [english.model.name]: { kind: 'ready' }, [vietnamese.model.name]: { kind: 'ready' } } })
    await state().remove(english)
    expect(state().language).toBe('vi')
    await state().remove(vietnamese)
    expect(state().language).toBeNull()
  })
})
