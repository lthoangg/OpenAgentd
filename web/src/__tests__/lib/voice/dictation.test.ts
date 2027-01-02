/**
 * A dictation says it listens only once sound arrives, and ends with a plain
 * reason when it stops arriving: an audio device that failed used to leave
 * "Listening" on screen with no words and no error. All sound up to the stop
 * reaches the engine, also when its model is late.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

import { fakeTimeouts } from '../../helpers/fake-timers'
import type { ToEngine } from '@/lib/voice/engine.worker'

/** Holds a model's loading until it is called. */
let loadModel: (() => void) | null = null
let slow = false
mock.module('@/api/voice-models', () => ({ fetchSpeechEngine: async () => new ArrayBuffer(0) }))
mock.module('@/utils/voice/model-store', () => ({
  readModel: async () => {
    if (slow) await new Promise<void>((resolve) => {
      const before = loadModel
      loadModel = () => { before?.(); resolve() }
    })
    return new ArrayBuffer(0)
  },
}))

const { startDictation } = await import('@/lib/voice/dictation')
const { LANGUAGES } = await import('@/utils/voice/models')

type Port = { onmessage: ((event: { data: { pcm: Float32Array; level: number } | null }) => void) | null; postMessage: () => void }
let port: Port
let stopAsked = 0
let contextError: (() => void) | null = null
let closed = 0
let fromEngine: ((event: { data: unknown }) => void) | null = null
const sent: ToEngine[] = []

const replaced = {
  Worker: class {
    set onmessage(listener: typeof fromEngine) { fromEngine = listener }
    onerror = null
    postMessage(message: ToEngine) {
      sent.push(message)
      // The worker answers in its own time, once the model before it is in.
      if (message.type === 'start') queueMicrotask(() => fromEngine?.({ data: { type: 'ready', segment: message.segment } }))
    }
    terminate() {}
  },
  AudioContext: class {
    state = 'running'
    destination = {}
    audioWorklet = { addModule: async () => {} }
    createMediaStreamSource() { return { connect() {} } }
    addEventListener(type: string, listener: () => void) { if (type === 'error') contextError = listener }
    async close() { closed++ }
  },
  AudioWorkletNode: class { port: Port = { onmessage: null, postMessage: () => { stopAsked++ } }; constructor() { port = this.port } connect() {} },
  isSecureContext: true,
}
const real = Object.fromEntries(Object.keys(replaced).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
for (const [key, value] of Object.entries(replaced)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
const realDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {}, onended: null }] }) } })
afterAll(() => {
  for (const [key, descriptor] of Object.entries(real)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else delete (globalThis as Record<string, unknown>)[key]
  }
  if (realDevices) Object.defineProperty(navigator, 'mediaDevices', realDevices)
})

let clock: ReturnType<typeof fakeTimeouts>
beforeEach(() => { clock = fakeTimeouts(); contextError = null; closed = 0; stopAsked = 0; sent.length = 0; slow = false; loadModel = null })
afterEach(() => clock.restore())

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const sound = (samples = 1280) => port.onmessage?.({ data: { pcm: new Float32Array(samples), level: 0.1 } })
/** The worklet's answer to a stop: what it still held, then the end. */
const flushed = async (samples = 0) => {
  if (samples > 0) sound(samples)
  port.onmessage?.({ data: null })
  await settle()
}
/** What the engine was told since the model loaded, audio as its length. */
const told = () => sent.filter(({ type }) => type !== 'load').map((message) => message.type === 'audio' ? message.pcm.length : message.type)
const answer = (segment: number) => fromEngine?.({ data: { type: 'heard', segment, heard: { settled: [{ text: 'word', join: false }], open: [] }, final: true } })

async function talk() {
  const log: string[] = []
  const dictation = startDictation({
    language: LANGUAGES[0],
    microphone: null,
    events: {
      onLive: () => log.push('live'),
      onHeard: () => log.push('heard'),
      onLevel() {},
      // As the composer does.
      onQuiet: () => { log.push('quiet'); dictation.finish() },
      onDone: () => log.push('done'),
      onNoModel() {},
      onFail: (reason) => log.push(`fail:${reason}`),
    },
  })
  await settle()
  return { log, dictation }
}

describe('a dictation whose sound fails', () => {
  it('listens from the first sound, not from the opened microphone', async () => {
    const { log, dictation } = await talk()
    expect(log).toEqual([])
    sound()
    sound()
    expect(log).toEqual(['live'])
    dictation.cancel()
  })

  it('says it cannot hear when no sound ever comes, and closes the microphone', async () => {
    const { log } = await talk()
    clock.tick(2_000)
    expect(log).toEqual([])
    clock.tick(2_000)
    expect(log).toEqual(['fail:silent'])
    expect(closed).toBe(1)
  })

  it('says so when the sound stops in the middle, and at once when the audio device fails', async () => {
    const first = await talk()
    sound()
    clock.tick(4_000)
    expect(first.log).toEqual(['live', 'fail:silent'])

    const second = await talk()
    sound()
    contextError?.()
    expect(second.log).toEqual(['live', 'fail:silent'])
  })

  it('does not mind the silence after it was stopped', async () => {
    const { log, dictation } = await talk()
    sound()
    dictation.finish()
    clock.tick(10_000)
    expect(log).toEqual(['live'])
    dictation.cancel()
  })
})

describe('the sound up to the stop', () => {
  it('reaches the engine before it finishes, and the microphone goes off', async () => {
    const { log, dictation } = await talk()
    sound()
    dictation.finish()
    await settle()
    expect(told()).toEqual(['start', 1280])
    expect(stopAsked).toBe(1)
    await flushed(256)
    expect(told()).toEqual(['start', 1280, 256, 'finish'])
    expect(closed).toBe(1)
    expect(log).toEqual(['live'])
    answer(dictation.segment())
    expect(log).toEqual(['live', 'heard', 'done'])
  })

  it('does not keep the microphone on when the audio thread gives no answer', async () => {
    const { dictation } = await talk()
    sound()
    dictation.finish()
    clock.tick(1_000)
    await settle()
    expect(told()).toEqual(['start', 1280, 'finish'])
    expect(closed).toBe(1)
    dictation.cancel()
  })

  it('is dropped by a cancel, which turns the microphone off at once', async () => {
    const { log, dictation } = await talk()
    sound()
    dictation.finish()
    dictation.cancel()
    expect(closed).toBe(1)
    await flushed(256)
    expect(told()).toEqual(['start', 1280, 'cancel'])
    expect(log).toEqual(['live'])
  })
})

describe('a model that loads slowly', () => {
  // An engine that holds no model yet: the quiet time after a dictation drops it.
  beforeEach(async () => {
    const { dictation } = await talk()
    dictation.cancel()
    clock.tick(10 * 60_000)
    sent.length = 0
    closed = 0
    slow = true
  })

  it('gets all the sound when the stop comes first, the last piece included', async () => {
    const { log, dictation } = await talk()
    sound()
    sound()
    dictation.finish()
    await flushed(256)
    expect(told()).toEqual([])
    loadModel?.()
    await settle()
    expect(told()).toEqual(['start', 1280, 1280, 256, 'finish'])
    answer(dictation.segment())
    expect(log).toEqual(['heard', 'done'])
  })

  it('listens only once the model is in, and keeps the sound from before', async () => {
    const { log, dictation } = await talk()
    expect(dictation.hasSound()).toBe(false)
    sound()
    sound()
    expect([log, dictation.hasSound()]).toEqual([[], true])
    loadModel?.()
    await settle()
    expect(log).toEqual(['live'])
    expect(told()).toEqual(['start', 1280, 1280])
    sound()
    expect(log).toEqual(['live'])
    dictation.cancel()
  })

  it('does not finish before the last piece when it loads while the microphone stops', async () => {
    const { dictation } = await talk()
    sound()
    dictation.finish()
    loadModel?.()
    await settle()
    expect(told()).toEqual(['start', 1280])
    await flushed(256)
    expect(told()).toEqual(['start', 1280, 256, 'finish'])
    dictation.cancel()
  })

  it('gives the waiting sound to the segment that replaced the first', async () => {
    const { dictation } = await talk()
    sound()
    dictation.next(LANGUAGES[1])
    sound()
    loadModel?.()
    await settle()
    expect(sent.filter(({ type }) => type === 'audio').map((message) => 'segment' in message && message.segment)).toEqual([dictation.segment(), dictation.segment()])
    expect(told()).toEqual(['start', 1280, 1280])
    dictation.cancel()
  })

  it('stops the microphone when the wait is full, writes what was kept and says it is not all', async () => {
    const { log, dictation } = await talk()
    for (let i = 0; i < 375; i++) { clock.tick(80); sound() }
    expect(log).toEqual(['quiet'])
    await flushed(256)
    expect(closed).toBe(1)
    loadModel?.()
    await settle()
    expect(told().length).toBe(378)
    expect(told().slice(-2)).toEqual([256, 'finish'])
    answer(dictation.segment())
    expect(log).toEqual(['quiet', 'heard', 'fail:slow-model'])
  })
})
