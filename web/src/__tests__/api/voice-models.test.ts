import { afterEach, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'

import { downloadModel } from '@/api/voice-models'
import { LANGUAGES, VAD, voiceLanguage } from '@/utils/voice/models'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const bytes = new TextEncoder().encode('a speech model')
const model = { name: 'xx.tzf.gz', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }

function serve(body: Uint8Array<ArrayBuffer>, status = 200): { url: string; init?: RequestInit }[] {
  const calls: { url: string; init?: RequestInit }[] = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    init?.signal?.throwIfAborted()
    return new Response(body, { status })
  }) as typeof fetch
  return calls
}

describe('downloading a speech model', () => {
  it('keeps the listed file and reports its bytes', async () => {
    const calls = serve(bytes)
    const seen: number[] = []
    const data = await downloadModel(model, (received) => seen.push(received), new AbortController().signal)
    expect(new Uint8Array(await data.arrayBuffer())).toEqual(bytes)
    expect(seen.at(-1)).toBe(bytes.length)
    expect(new URL(calls[0]!.url).origin).toBe('https://huggingface.co')
    expect(calls[0]!.init).toMatchObject({ credentials: 'omit' })
  })

  it('refuses a file of the right size with other bytes', async () => {
    const other = bytes.slice()
    other[0]! ^= 1
    serve(other)
    expect(downloadModel(model, () => {}, new AbortController().signal)).rejects.toThrow('damaged')
  })

  it('refuses a file that is too short or too long', async () => {
    serve(bytes.slice(1))
    await expect(downloadModel(model, () => {}, new AbortController().signal)).rejects.toThrow('damaged')
    serve(new Uint8Array([...bytes, 1]))
    await expect(downloadModel(model, () => {}, new AbortController().signal)).rejects.toThrow('damaged')
  })

  it('says when the publisher refuses it', async () => {
    serve(bytes, 503)
    expect(downloadModel(model, () => {}, new AbortController().signal)).rejects.toThrow('503')
  })
})

describe('the model list', () => {
  it('names each language once, with a hash for its file', () => {
    expect(new Set(LANGUAGES.map(({ code }) => code)).size).toBe(LANGUAGES.length)
    expect(new Set(LANGUAGES.map(({ name }) => name)).size).toBe(LANGUAGES.length)
    for (const { model: listed } of LANGUAGES) expect(listed.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(VAD.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('shows a language without its script or dialect on the button', () => {
    expect(['en', 'vi', 'zh-Hans', 'sr_latn'].map((code) => voiceLanguage(code)?.tag)).toEqual(['EN', 'VI', 'ZH', 'SR'])
  })
})
