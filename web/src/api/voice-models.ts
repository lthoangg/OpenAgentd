/**
 * Voice input's downloads: the engine, from the app itself, and speech
 * models, straight from their publisher (``utils/voice/models.ts``). Neither
 * goes through the OpenAgentd server, and no credential goes with them.
 */
import { gunzip } from '@/utils/voice/model-store'
import { modelUrl, type ModelFile } from '@/utils/voice/models'

/** The engine's WebAssembly, unpacked. */
export async function fetchSpeechEngine(): Promise<ArrayBuffer> {
  const response = await fetch(new URL('../lib/voice/engine/tinyasr.wasm.gz', import.meta.url))
  if (!response.ok) throw new Error(`The speech engine did not load (${response.status})`)
  return gunzip(await response.blob())
}

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Download one model. ``onProgress`` hears the bytes so far. Rejects on a
 * network failure, on ``signal``, and when the file is not the listed one.
 */
export async function downloadModel(model: ModelFile, onProgress: (received: number) => void, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(modelUrl(model), { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok || !response.body) throw new Error(`The download failed (${response.status})`)
  const reader = response.body.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.length
    if (received > model.bytes) {
      await reader.cancel()
      break
    }
    parts.push(value)
    onProgress(received)
  }
  const data = new Blob(parts)
  const sum = received === model.bytes ? hex(await crypto.subtle.digest('SHA-256', await data.arrayBuffer())) : ''
  if (sum !== model.sha256) throw new Error('The download is damaged. Try again')
  return data
}
