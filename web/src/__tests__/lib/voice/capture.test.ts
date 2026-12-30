import { afterAll, describe, expect, it } from 'bun:test'

type Piece = { pcm: Float32Array; level: number }
type Processor = { process: (inputs: Float32Array[][]) => boolean }

const pieces: Piece[] = []
let Capture: new () => Processor
const scope = globalThis as Record<string, unknown>
scope.AudioWorkletProcessor = class { port = { postMessage: (piece: Piece) => pieces.push(piece) } }
scope.registerProcessor = (_name: string, processor: new () => Processor) => { Capture = processor }
scope.sampleRate = 48_000
// @ts-expect-error -- plain JavaScript without types: it runs in the audio thread
await import('@/lib/voice/capture.worklet.js')

afterAll(() => {
  for (const name of ['AudioWorkletProcessor', 'registerProcessor', 'sampleRate']) delete scope[name]
})

/** One second of a 440 Hz tone in the 128-sample blocks a browser delivers. */
function record(rate: number): Piece[] {
  pieces.length = 0
  scope.sampleRate = rate
  const processor = new Capture()
  for (let at = 0; at + 128 <= rate; at += 128) {
    processor.process([[Float32Array.from({ length: 128 }, (_, i) => Math.sin((2 * Math.PI * 440 * (at + i)) / rate) * 0.5)]])
  }
  return [...pieces]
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
    pieces.length = 0
    expect(new Capture().process([[]])).toBe(true)
    expect(pieces).toEqual([])
  })
})
