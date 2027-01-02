import { afterAll, describe, expect, it } from 'bun:test'

type Piece = { pcm: Float32Array; level: number }
type Processor = { process: (inputs: Float32Array[][]) => boolean; port: { onmessage: () => void } }

const posted: (Piece | null)[] = []
let Capture: new () => Processor
const scope = globalThis as Record<string, unknown>
scope.AudioWorkletProcessor = class { port = { postMessage: (piece: Piece | null) => posted.push(piece) } }
scope.registerProcessor = (_name: string, processor: new () => Processor) => { Capture = processor }
scope.sampleRate = 48_000
// @ts-expect-error -- plain JavaScript without types: it runs in the audio thread
await import('@/lib/voice/capture.worklet.js')

afterAll(() => {
  for (const name of ['AudioWorkletProcessor', 'registerProcessor', 'sampleRate']) delete scope[name]
})

/** One second of a 440 Hz tone in the 128-sample blocks a browser delivers. */
function record(rate: number): Piece[] {
  posted.length = 0
  scope.sampleRate = rate
  const processor = new Capture()
  for (let at = 0; at + 128 <= rate; at += 128) {
    processor.process([[Float32Array.from({ length: 128 }, (_, i) => Math.sin((2 * Math.PI * 440 * (at + i)) / rate) * 0.5)]])
  }
  return posted.filter((piece) => piece !== null)
}

describe('microphone capture', () => {
  for (const rate of [48_000, 44_100, 16_000]) {
    it(`turns ${rate} Hz into 16 kHz without losing the tone`, () => {
      const got = record(rate)
      expect(got.length).toBe(12) // 80 ms pieces of one second
      const pcm = got.flatMap((piece) => [...piece.pcm])
      const crossings = pcm.filter((value, i) => i > 0 && pcm[i - 1]! < 0 && value >= 0).length
      expect(Math.abs(crossings - 440 * (pcm.length / 16_000))).toBeLessThan(3)
      expect(got[5]!.level).toBeCloseTo(0.5 / Math.SQRT2, 1)
    })
  }

  it('waits while the microphone has no input', () => {
    posted.length = 0
    expect(new Capture().process([[]])).toBe(true)
    expect(posted).toEqual([])
  })

  it('hands over the unfinished piece when asked to stop, then says it is done and takes no more', () => {
    posted.length = 0
    scope.sampleRate = 16_000
    const processor = new Capture()
    const block = (at: number) => Float32Array.from({ length: 128 }, (_, i) => (at + i + 1) / 2048)
    for (let at = 0; at < 1536; at += 128) processor.process([[block(at)]])
    processor.port.onmessage()
    expect(processor.process([[block(1536)]])).toBe(false)
    expect(posted.map((piece) => piece?.pcm.length ?? null)).toEqual([1280, 256, null])
    const pcm = posted.flatMap((piece) => [...(piece?.pcm ?? [])])
    expect(pcm).toEqual(Array.from({ length: 1536 }, (_, i) => (i + 1) / 2048))
    expect(posted[1]!.level).toBeCloseTo(1408 / 2048, 1)
  })

  it('hands over no empty piece', () => {
    posted.length = 0
    const silent = new Capture()
    silent.port.onmessage()
    expect(posted).toEqual([null])

    posted.length = 0
    scope.sampleRate = 16_000
    const full = new Capture()
    for (let at = 0; at < 1280; at += 128) full.process([[new Float32Array(128)]])
    full.port.onmessage()
    expect(posted.map((piece) => piece?.pcm.length ?? null)).toEqual([1280, null])
  })
})
