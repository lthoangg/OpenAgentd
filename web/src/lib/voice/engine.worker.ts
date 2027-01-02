/**
 * The speech engine off the main thread. Messages are handled strictly in
 * order, so audio sent after ``load`` waits for the model by itself.
 */
import { loadEngine, type Engine, type EngineSegment, type Heard } from './engine'

export type ToEngine =
  | { type: 'load'; wasm?: ArrayBuffer; model: ArrayBuffer; vad: ArrayBuffer }
  | { type: 'start'; segment: number; language: string }
  | { type: 'audio'; segment: number; pcm: Float32Array<ArrayBuffer> }
  | { type: 'finish'; segment: number }
  | { type: 'cancel' }

export type FromEngine =
  /** The model is in and the segment takes audio. */
  | { type: 'ready'; segment: number }
  | { type: 'heard'; segment: number; heard: Heard; final: boolean }
  | { type: 'failed'; message: string }

let engine: Engine | null = null
let current: { id: number; segment: EngineSegment } | null = null

async function handle(message: ToEngine): Promise<void> {
  switch (message.type) {
    case 'load':
      // A segment reads the model it started on.
      current?.segment.free()
      current = null
      if (message.wasm) engine = await loadEngine(message.wasm)
      engine?.use(new Uint8Array(message.model), new Uint8Array(message.vad))
      return
    case 'start':
      if (!engine) throw new Error('The speech engine is not loaded')
      current?.segment.free()
      current = null
      current = { id: message.segment, segment: engine.start(message.language) }
      send({ type: 'ready', segment: message.segment })
      return
    case 'audio': {
      if (current?.id !== message.segment) return
      const heard = current.segment.push(message.pcm)
      if (heard) send({ type: 'heard', segment: message.segment, heard, final: false })
      return
    }
    case 'finish': {
      if (current?.id !== message.segment) return
      const { segment } = current
      current = null
      send({ type: 'heard', segment: message.segment, heard: segment.finish(), final: true })
      return
    }
    case 'cancel':
      current?.segment.free()
      current = null
  }
}

const scope = self as unknown as { postMessage: (message: FromEngine) => void; onmessage: ((event: MessageEvent<ToEngine>) => void) | null }
const send = (message: FromEngine) => scope.postMessage(message)

let queue = Promise.resolve()
scope.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data)).catch((error: unknown) => {
    // A trap leaves the engine unusable; the page drops this worker.
    send({ type: 'failed', message: error instanceof Error ? error.message : String(error) })
  })
}
