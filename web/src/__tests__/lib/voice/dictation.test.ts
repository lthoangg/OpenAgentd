/**
 * A dictation says it listens only once sound arrives, and ends with a plain
 * reason when it stops arriving: an audio device that failed used to leave
 * "Listening" on screen with no words and no error.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

import { fakeTimeouts } from '../../helpers/fake-timers'

mock.module('@/api/voice-models', () => ({ fetchSpeechEngine: async () => new ArrayBuffer(0) }))
mock.module('@/utils/voice/model-store', () => ({ readModel: async () => new ArrayBuffer(0) }))

const { startDictation } = await import('@/lib/voice/dictation')
const { LANGUAGES } = await import('@/utils/voice/models')

type Port = { onmessage: ((event: { data: { pcm: Float32Array; level: number } }) => void) | null }
let port: Port
let contextError: (() => void) | null = null
let closed = 0

const replaced = {
  Worker: class { onmessage = null; onerror = null; postMessage() {} terminate() {} },
  AudioContext: class {
    state = 'running'
    destination = {}
    audioWorklet = { addModule: async () => {} }
    createMediaStreamSource() { return { connect() {} } }
    addEventListener(type: string, listener: () => void) { if (type === 'error') contextError = listener }
    async close() { closed++ }
  },
  AudioWorkletNode: class { port: Port = { onmessage: null }; constructor() { port = this.port } connect() {} },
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
beforeEach(() => { clock = fakeTimeouts(); contextError = null; closed = 0 })
afterEach(() => clock.restore())

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const sound = () => port.onmessage?.({ data: { pcm: new Float32Array(1280), level: 0.1 } })

async function talk() {
  const log: string[] = []
  const dictation = startDictation({
    language: LANGUAGES[0],
    microphone: null,
    events: { onLive: () => log.push('live'), onHeard() {}, onLevel() {}, onQuiet: () => log.push('quiet'), onDone: () => log.push('done'), onNoModel() {}, onFail: (reason) => log.push(`fail:${reason}`) },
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
