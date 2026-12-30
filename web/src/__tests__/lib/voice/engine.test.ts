import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

import { foldEvents, loadEngine } from '@/lib/voice/engine'

const FOLDER = new URL('../../../lib/voice/engine/', import.meta.url)
const wasm = gunzipSync(readFileSync(new URL('tinyasr.wasm.gz', FOLDER)))
const words = (...texts: string[]) => texts.map((text) => ({ text, join: false }))

describe('the speech engine', () => {
  it('ships the bytes its checksum names', () => {
    const [sum] = readFileSync(new URL('tinyasr.wasm.sha256', FOLDER), 'utf8').split(' ')
    expect(createHash('sha256').update(wasm).digest('hex')).toBe(sum)
  })

  it('says why a damaged model does not load, and takes another after it', async () => {
    const engine = await loadEngine(wasm)
    const damaged = new Uint8Array(4096).fill(7)
    expect(() => engine.use(damaged, damaged)).toThrow(/\w/)
    expect(() => engine.use(damaged, damaged)).toThrow(/\w/)
  })

  it('refuses to start without a model', async () => {
    const engine = await loadEngine(wasm)
    expect(() => engine.start('en')).toThrow()
  })
})

describe('foldEvents', () => {
  it('replaces the open words and keeps the settled ones', () => {
    const settled = { settled: words('Add', 'tests.'), open: words('Then') }
    expect(foldEvents(settled, [{ type: 'partial', open: words('Then', 'run'), tail: words('it') }]))
      .toEqual({ settled: words('Add', 'tests.'), open: words('Then', 'run', 'it') })
  })

  it('settles committed words and clears the open ones', () => {
    expect(foldEvents({ settled: words('A'), open: words('b') }, [{ type: 'commit', words: words('B.') }, { type: 'partial', open: [], tail: words('c') }]))
      .toEqual({ settled: words('A', 'B.'), open: words('c') })
  })

  it('keeps words that are written without a space', () => {
    expect(foldEvents({ settled: [], open: [] }, [{ type: 'commit', words: [{ text: '你' }, { text: '好', join: true }] }])?.settled)
      .toEqual([{ text: '你', join: false }, { text: '好', join: true }])
  })

  it('answers null when nothing changed the text', () => {
    expect(foldEvents({ settled: [], open: [] }, [{ type: 'eou' }])).toBeNull()
  })
})
