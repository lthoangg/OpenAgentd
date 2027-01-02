/**
 * One dictation: the microphone, the engine's worker, and a language's
 * model, joined. Loaded on the first use of the microphone button.
 *
 * Recording starts before the model is ready: the pieces wait here and go
 * to the engine once it is, so the first words are never lost. When the wait
 * is full the microphone goes off; the words kept are still written, and the
 * dictation ends as ``slow-model``, never as if it were whole. A segment is
 * a run of speech the engine answers as one text; ``next`` ends one and
 * opens another (another language, or after an edit) with the microphone
 * still on. Audio goes to the worker and nowhere else.
 *
 * The worker, with one model in it, stays for ``IDLE_MS`` after the last
 * dictation, then goes, and its memory with it.
 */
import { fetchSpeechEngine } from '@/api/voice-models'
import { readModel } from '@/utils/voice/model-store'
import { VAD, type VoiceLanguage } from '@/utils/voice/models'
import type { FromEngine, ToEngine } from './engine.worker'
import type { VoiceFailure } from './dictation-state'
import type { SegmentHeard } from './splice'

const IDLE_MS = 5 * 60_000
/** Without a new word for this long the microphone goes off by itself. */
const QUIET_MS = 60_000
/** A microphone sends a piece every 80 ms, silence included: none for this long, and it does not work. */
const NO_SOUND_MS = 3_000
/** Pieces kept while a model loads: 30 s of speech. */
const MAX_WAITING = 375
/** The audio thread hands over its last piece within a few ms; one that does not answer must not keep the microphone on. */
const LAST_PIECE_MS = 250

export interface DictationEvents {
  /** Sound comes in and the model is loaded: what is said now is written at once. */
  onLive: () => void
  onHeard: (heard: SegmentHeard) => void
  /** Loudness, 0 to 1, about 12 times a second. */
  onLevel: (level: number) => void
  /** Nobody spoke for a while, the microphone went away, or a slow model filled the wait: time to finish. */
  onQuiet: () => void
  /** Every word was heard; nothing comes after it. */
  onDone: () => void
  /** The model is not on this device any more. */
  onNoModel: () => void
  onFail: (reason: VoiceFailure) => void
}

export interface Dictation {
  /** The segment words are taken from now. */
  segment: () => number
  next: (language: VoiceLanguage) => void
  /** Sound came in, maybe before the model was loaded: a stop has words to write. */
  hasSound: () => boolean
  /** Microphone off; the last words follow, then ``onDone`` (``onFail`` when a slow model cut them short). */
  finish: () => void
  /** Microphone off, and nothing more is reported. */
  cancel: () => void
}

class VoiceError extends Error {
  readonly reason: VoiceFailure
  constructor(reason: VoiceFailure) {
    super(reason)
    this.reason = reason
  }
}

// ── The engine's worker, shared by dictations ───────────────────────────────

interface EngineHost {
  worker: Worker
  /** The model file it holds. */
  model: string | null
  loaded: boolean
}

let host: EngineHost | null = null
let idle: ReturnType<typeof setTimeout> | undefined
let segments = 0

function engineHost(): EngineHost {
  clearTimeout(idle)
  host ??= { worker: new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' }), model: null, loaded: false }
  return host
}

function dropEngine(): void {
  clearTimeout(idle)
  host?.worker.terminate()
  host = null
}

function restEngine(): void {
  clearTimeout(idle)
  idle = setTimeout(dropEngine, IDLE_MS)
}

function post(engine: EngineHost, message: ToEngine, transfer: Transferable[] = []): void {
  engine.worker.postMessage(message, transfer)
}

/** Put ``language``'s model in the engine; false when it is not on this device. */
async function loadModel(engine: EngineHost, language: VoiceLanguage, wanted: () => boolean): Promise<boolean> {
  const { model } = language
  if (engine.model === model.name) return true
  const [wasm, asr, vad] = await Promise.all([engine.loaded ? undefined : fetchSpeechEngine(), readModel(model), readModel(VAD)])
  if (!asr || !vad) return false
  // Another segment started meanwhile, with a model of its own.
  if (!wanted()) return true
  post(engine, { type: 'load', wasm, model: asr, vad }, [asr, vad, ...(wasm ? [wasm] : [])])
  engine.loaded = true
  engine.model = model.name
  return true
}

// ── The microphone ──────────────────────────────────────────────────────────

interface Piece {
  pcm: Float32Array<ArrayBuffer>
  level: number
}

interface Microphone {
  close: () => void
  /** Take no more sound; resolves once every piece up to now was handed over. */
  drain: () => Promise<void>
}

function microphoneFailure(error: unknown): VoiceFailure {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no-microphone'
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy'
  return 'engine'
}

async function openMicrophone(deviceId: string | null, onPiece: (piece: Piece) => void, onLost: () => void, onBroken: () => void): Promise<Microphone> {
  if (!window.isSecureContext) throw new VoiceError('insecure')
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') throw new VoiceError('unsupported')
  let stream: MediaStream
  try {
    // The engine learned from plain recordings: echo and noise processing only
    // lose speech, and on Apple devices they turn other sound down.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, ...(deviceId ? { deviceId: { ideal: deviceId } } : {}) },
    })
  } catch (error) {
    throw new VoiceError(microphoneFailure(error))
  }
  const context = new AudioContext()
  // The device went wrong: no engine then closes the context or ends the track.
  context.addEventListener('error', onBroken)
  const close = () => {
    for (const track of stream.getTracks()) {
      track.onended = null
      track.stop()
    }
    void context.close().catch(() => undefined)
  }
  let drain: Microphone['drain']
  try {
    await context.audioWorklet.addModule(new URL('./capture.worklet.js?no-inline', import.meta.url))
    const capture = new AudioWorkletNode(context, 'oa-voice-capture', { channelCount: 1, channelCountMode: 'explicit' })
    let drained = () => {}
    capture.port.onmessage = ({ data }: MessageEvent<Piece | null>) => {
      if (data) onPiece(data)
      else drained()
    }
    drain = () => new Promise((resolve) => {
      const late = setTimeout(resolve, LAST_PIECE_MS)
      drained = () => {
        clearTimeout(late)
        resolve()
      }
      capture.port.postMessage(null)
    })
    context.createMediaStreamSource(stream).connect(capture)
    // It writes no sound; connected so every engine keeps it running.
    capture.connect(context.destination)
    if (context.state === 'suspended') await context.resume()
  } catch (error) {
    close()
    throw error
  }
  for (const track of stream.getTracks()) track.onended = onLost
  return { close, drain }
}

/** Loudness as the eye expects it: quiet speech already moves the bars. */
const shownLevel = (rms: number) => Math.min(1, Math.sqrt(rms * 5))

// ── A dictation ─────────────────────────────────────────────────────────────

export function startDictation({ language, microphone, events }: {
  language: VoiceLanguage
  microphone: string | null
  events: DictationEvents
}): Dictation {
  const engine = engineHost()
  let segment = ++segments
  const first = segment
  /** The engine takes audio for ``segment``; until then it waits in ``waiting``. */
  let ready = false
  let waiting: Float32Array<ArrayBuffer>[] = []
  let finishing = false
  /** After ``finishing``: every piece was handed over, and the microphone is off. */
  let drained = false
  /** The wait for the model was full before the speech was over. */
  let cutShort = false
  let over = false
  let mic: Microphone | null = null
  let quiet: ReturnType<typeof setTimeout> | undefined
  let deaf: ReturnType<typeof setTimeout> | undefined
  let sounding = false
  let modelReady = false
  let live = false
  let lastText = ''

  const end = () => {
    over = true
    clearTimeout(quiet)
    clearTimeout(deaf)
    mic?.close()
    mic = null
    engine.worker.onmessage = null
    engine.worker.onerror = null
    restEngine()
  }
  // The cause goes to the console for a bug report; what was said never does.
  const fail = (reason: VoiceFailure, cause?: unknown) => {
    if (over) return
    console.warn('voice_input_failed', { reason, cause })
    end()
    dropEngine()
    events.onFail(reason)
  }
  const stillSpeaking = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => { if (!over && !finishing) events.onQuiet() }, QUIET_MS)
  }

  const goLive = () => {
    if (live || finishing || !sounding || !modelReady) return
    live = true
    stillSpeaking()
    events.onLive()
  }

  const expectSound = () => {
    clearTimeout(deaf)
    deaf = setTimeout(() => fail('silent'), NO_SOUND_MS)
  }

  /** The engine finishes once it has the model and all the sound, whichever comes last. */
  const finishSegment = () => {
    if (ready && drained) post(engine, { type: 'finish', segment })
  }

  const stopMicrophone = async (open: Microphone) => {
    await open.drain()
    if (over) return
    open.close()
    mic = null
    drained = true
    finishSegment()
  }

  const open = (spoken: VoiceLanguage) => {
    const mine = segment
    ready = false
    loadModel(engine, spoken, () => !over && mine === segment).then((loaded) => {
      if (over || mine !== segment) return
      if (!loaded) {
        end()
        events.onNoModel()
        return
      }
      post(engine, { type: 'start', segment, language: spoken.code })
      for (const pcm of waiting) post(engine, { type: 'audio', segment, pcm }, [pcm.buffer])
      waiting = []
      ready = true
      finishSegment()
    }).catch((error: unknown) => fail('engine', error))
  }

  engine.worker.onmessage = ({ data }: MessageEvent<FromEngine>) => {
    if (over) return
    if (data.type === 'failed') {
      fail('engine', data.message)
      return
    }
    // From a dictation cancelled just before this one.
    if (data.segment < first) return
    if (data.type === 'ready') {
      modelReady = true
      goLive()
      return
    }
    const text = [...data.heard.settled, ...data.heard.open].map((word) => word.text).join(' ')
    if (text !== lastText) stillSpeaking()
    lastText = text
    events.onHeard({ segment: data.segment, heard: data.heard, final: data.final })
    if (finishing && data.final && data.segment === segment) {
      end()
      if (cutShort) events.onFail('slow-model')
      else events.onDone()
    }
  }
  engine.worker.onerror = (event) => fail('engine', event.message)

  open(language)
  openMicrophone(microphone, ({ pcm, level }) => {
    if (over || drained) return
    if (!finishing) {
      expectSound()
      sounding = true
      goLive()
      events.onLevel(shownLevel(level))
    }
    if (ready) post(engine, { type: 'audio', segment, pcm }, [pcm.buffer])
    else waiting.push(pcm)
    if (waiting.length >= MAX_WAITING && !finishing) {
      cutShort = true
      events.onQuiet()
    }
  }, () => { if (!over && !finishing) events.onQuiet() }, () => { if (!finishing) fail('silent') }).then((opened) => {
    if (over) {
      opened.close()
      return
    }
    mic = opened
    if (finishing) void stopMicrophone(opened)
    else expectSound()
  }, (error: unknown) => fail(error instanceof VoiceError ? error.reason : 'engine', error))

  return {
    segment: () => segment,
    hasSound: () => sounding,
    next(spoken) {
      if (over || finishing) return
      if (ready) post(engine, { type: 'finish', segment })
      segment = ++segments
      open(spoken)
    },
    finish() {
      if (over || finishing) return
      finishing = true
      clearTimeout(quiet)
      clearTimeout(deaf)
      if (mic) void stopMicrophone(mic)
    },
    cancel() {
      if (over) return
      if (engine.loaded) post(engine, { type: 'cancel' })
      end()
    },
  }
}
