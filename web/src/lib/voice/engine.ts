/**
 * TinyASR's WebAssembly build behind three calls: ``loadEngine`` compiles
 * it, ``use`` puts one language's model in it, ``start`` opens a segment
 * that takes audio and answers with the whole text so far.
 *
 * The engine reports deltas (``commit``, ``partial``, ``replace``); a
 * segment folds them, so everything after it works on snapshots and a
 * missed one costs nothing. Runs in the worker (``engine.worker.ts``); kept
 * apart from it so a test can drive it without one.
 *
 * Built by ``scripts/build_tinyasr_wasm.sh``; the C API is TinyASR's
 * ``include/tinyasr.h``.
 */

/** One recognised word. ``join``: written without a space before it (Chinese, Khmer). */
export interface SpokenWord {
  text: string
  join: boolean
}

/** All of a segment's words: the settled ones never change, the open ones may. */
export interface Heard {
  settled: SpokenWord[]
  open: SpokenWord[]
}

export interface EngineSegment {
  /** Feed 16 kHz mono audio; the text when it changed, else null. */
  push: (pcm: Float32Array) => Heard | null
  /** The end of the audio: every word settles. Frees the segment. */
  finish: () => Heard
  /** Drop it without an answer. */
  free: () => void
}

export interface Engine {
  /** Replace the model in use. Throws with the engine's own reason. */
  use: (model: Uint8Array, vad: Uint8Array) => void
  start: (language: string) => EngineSegment
}

interface Exports {
  memory: WebAssembly.Memory
  tinyasr_alloc: (size: number) => number
  tinyasr_dealloc: (at: number, size: number) => void
  tinyasr_load: (asr: number, asrLen: number, vad: number, vadLen: number, err: number, errLen: number) => number
  tinyasr_free: (models: number) => void
  tinyasr_clock: () => number
  tinyasr_session_new: (models: number, lang: number, clock: number, beam: number, lowCpu: number, err: number, errLen: number) => number
  tinyasr_session_push: (session: number, pcm: number, samples: number) => number
  tinyasr_session_finish: (session: number) => number
  tinyasr_session_free: (session: number) => void
}

type EngineWord = { text: string; join?: boolean }
type EngineEvent =
  | { type: 'commit' | 'replace'; words: EngineWord[] }
  | { type: 'partial'; open: EngineWord[]; tail: EngineWord[] }
  | { type: 'eou' }

const ERROR_BYTES = 512
/** The engine's default width of its second pass. */
const BEAM = 0
/** A narrower search while a sentence is still open; its end gets the full one. */
const LOW_CPU = 1

const toWord = ({ text, join }: EngineWord): SpokenWord => ({ text, join: join === true })

/** Fold the engine's events into the text so far; null when none changed it. */
export function foldEvents(heard: Heard, events: readonly EngineEvent[]): Heard | null {
  let next: Heard | null = null
  for (const event of events) {
    const settled: SpokenWord[] = (next ?? heard).settled
    if (event.type === 'commit') next = { settled: [...settled, ...event.words.map(toWord)], open: [] }
    else if (event.type === 'replace') next = { settled: event.words.map(toWord), open: [] }
    else if (event.type === 'partial') next = { settled, open: [...event.open, ...event.tail].map(toWord) }
  }
  return next
}

export async function loadEngine(wasm: BufferSource): Promise<Engine> {
  const { instance } = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } })
  const engine = instance.exports as unknown as Exports
  // Read again on every use: the memory's buffer is replaced when it grows.
  const bytes = () => new Uint8Array(engine.memory.buffer)

  const put = (data: Uint8Array): { at: number; free: () => void } => {
    const at = engine.tinyasr_alloc(data.length)
    if (at === 0) throw new Error('Not enough memory for the speech model')
    bytes().set(data, at)
    return { at, free: () => engine.tinyasr_dealloc(at, data.length) }
  }
  const text = (at: number): string => {
    const memory = bytes()
    return new TextDecoder().decode(memory.subarray(at, memory.indexOf(0, at)))
  }
  /** Run a call that answers 0 on failure and writes why. */
  const orThrow = (call: (err: number, errLen: number) => number): number => {
    const err = put(new Uint8Array(ERROR_BYTES))
    try {
      const result = call(err.at, ERROR_BYTES)
      if (result === 0) throw new Error(text(err.at) || 'The speech engine failed')
      return result
    } finally {
      err.free()
    }
  }

  let models = 0

  return {
    use(model, vad) {
      // One model at a time: together they would double the memory.
      if (models !== 0) engine.tinyasr_free(models)
      models = 0
      const asr = put(model)
      try {
        const detector = put(vad)
        try {
          models = orThrow((err, len) => engine.tinyasr_load(asr.at, model.length, detector.at, vad.length, err, len))
        } finally {
          detector.free()
        }
      } finally {
        asr.free()
      }
    },
    start(language) {
      const code = put(new TextEncoder().encode(`${language}\0`))
      let session: number
      try {
        session = orThrow((err, len) => engine.tinyasr_session_new(models, code.at, engine.tinyasr_clock(), BEAM, LOW_CPU, err, len))
      } finally {
        code.free()
      }
      let heard: Heard = { settled: [], open: [] }
      const fold = (at: number): Heard | null => {
        const next = foldEvents(heard, JSON.parse(text(at)) as EngineEvent[])
        if (next) heard = next
        return next
      }
      return {
        push(pcm) {
          const audio = put(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength))
          try {
            return fold(engine.tinyasr_session_push(session, audio.at, pcm.length))
          } finally {
            audio.free()
          }
        },
        finish() {
          fold(engine.tinyasr_session_finish(session))
          engine.tinyasr_session_free(session)
          return { settled: [...heard.settled, ...heard.open], open: [] }
        },
        free: () => engine.tinyasr_session_free(session),
      }
    },
  }
}
