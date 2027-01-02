/**
 * The microphone as the speech engine takes it: 16 kHz mono in 80 ms
 * pieces, each with its loudness for the level bars. Resampled here from the
 * device's own rate, since a 16 kHz AudioContext on a 48 kHz microphone is
 * silent on some setups. Any message stops it: it hands over the piece it
 * was filling, then ``null``, and takes no more sound. Plain JavaScript: an
 * AudioWorklet module is loaded by address, so the bundler ships this file
 * as it is.
 */
const RATE = 16000
const PIECE = 1280

class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.piece = new Float32Array(PIECE)
    this.filled = 0
    /** Where the next output sample falls, in input samples of this block. */
    this.at = 0
    this.lastRaw = 0
    this.lastSmooth = 0
    this.stopped = false
    this.port.onmessage = () => this.stop()
  }

  process([input]) {
    if (this.stopped) return false
    const raw = input[0]
    if (!raw) return true
    const step = sampleRate / RATE
    const size = raw.length
    // A 3-sample average before dropping samples keeps hiss from folding into speech.
    const smooth = new Float32Array(size)
    for (let i = 0; i < size; i++) {
      const before = i > 0 ? raw[i - 1] : this.lastRaw
      const after = i + 1 < size ? raw[i + 1] : raw[i]
      smooth[i] = step >= 2 ? (before + raw[i] + after) / 3 : raw[i]
    }
    let at = this.at
    while (at < size - 1) {
      const whole = Math.floor(at)
      const from = whole < 0 ? this.lastSmooth : smooth[whole]
      this.push(from + (smooth[whole + 1] - from) * (at - whole))
      at += step
    }
    this.at = at - size
    this.lastRaw = raw[size - 1]
    this.lastSmooth = smooth[size - 1]
    return true
  }

  push(sample) {
    this.piece[this.filled++] = sample
    if (this.filled === PIECE) this.send()
  }

  send() {
    const pcm = this.filled === PIECE ? this.piece : this.piece.slice(0, this.filled)
    let sum = 0
    for (const value of pcm) sum += value * value
    this.piece = new Float32Array(PIECE)
    this.filled = 0
    this.port.postMessage({ pcm, level: Math.sqrt(sum / pcm.length) }, [pcm.buffer])
  }

  stop() {
    if (this.stopped) return
    this.stopped = true
    // The last input sample waited for the one after it.
    for (; this.at < 0; this.at += sampleRate / RATE) this.push(this.lastSmooth)
    if (this.filled > 0) this.send()
    this.port.postMessage(null)
  }
}

registerProcessor('oa-voice-capture', Capture)
