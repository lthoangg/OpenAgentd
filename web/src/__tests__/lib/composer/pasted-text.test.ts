/**
 * A long paste carried inside a chat message: written as a tagged block on
 * send, read back into chips (composer) and cards (chat bubble).
 */
import { describe, expect, it } from 'bun:test'

import {
  composeWithPastedText,
  isLongPaste,
  normalizePaste,
  pastedTextLines,
  pastedTextPlainText,
  pastedTextSummary,
  serializePastedText,
  splitPastedText,
} from '@/lib/composer/pasted-text'

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n')

describe('pasted text', () => {
  it('counts a paste as long at 40 lines or 4,000 characters, not below', () => {
    expect(isLongPaste(lines(39))).toBe(false)
    expect(isLongPaste(lines(40))).toBe(true)
    expect(isLongPaste('x'.repeat(3999))).toBe(false)
    expect(isLongPaste('x'.repeat(4000))).toBe(true)
  })

  it('turns every line ending into one newline, so the block survives the CRLF a form post adds', () => {
    expect(normalizePaste('a\r\nb\rc\n')).toBe('a\nb\nc\n')
  })

  it('writes the typed text first, then each paste as a tagged block with its size', () => {
    const message = composeWithPastedText('why does this fail?', [{ text: 'one\ntwo' }])
    expect(message).toBe('why does this fail?\n\n<pasted-text lines="2" chars="7">\none\ntwo\n</pasted-text>')
  })

  it('reads the blocks back out of a message, text and all, in order', () => {
    const pastes = [{ text: lines(50) }, { text: 'second\npaste' }]
    const split = splitPastedText(composeWithPastedText('compare these', pastes))
    expect(split.text).toBe('compare these')
    expect(split.blocks).toEqual(pastes)
  })

  it('keeps a paste that itself contains the closing tag or code fences whole', () => {
    const tricky = 'before\n</pasted-text>\n```ts\nconst a = 1\n```\n<pasted-text lines="1" chars="1">\nafter'
    const split = splitPastedText(composeWithPastedText('look', [{ text: tricky }]))
    expect(split.blocks).toEqual([{ text: tricky }])
    expect(split.text).toBe('look')
  })

  it('reads a block back after a form post turned its newlines into CRLF', () => {
    const message = composeWithPastedText('hi', [{ text: 'a\nb\nc' }]).replace(/\n/g, '\r\n')
    expect(splitPastedText(message)).toEqual({ text: 'hi', blocks: [{ text: 'a\nb\nc' }] })
  })

  it('leaves a message with no block, or a damaged one, as it is', () => {
    expect(splitPastedText('plain text')).toEqual({ text: 'plain text', blocks: [] })
    const damaged = '<pasted-text lines="2" chars="99">\nshort'
    expect(splitPastedText(damaged)).toEqual({ text: damaged, blocks: [] })
  })

  it('names a paste by its size, and summarises it in one line for plain-text surfaces', () => {
    expect(pastedTextLines({ text: lines(312) })).toBe(312)
    expect(pastedTextSummary({ text: lines(312) })).toBe('Pasted text · 312 lines')
    expect(pastedTextSummary({ text: 'one line' })).toBe('Pasted text · 1 line')
    expect(pastedTextPlainText(composeWithPastedText('why?', [{ text: lines(3) }]))).toBe('why?\n[Pasted text · 3 lines]')
  })

  it('serializes a block on its own, for the composer draft', () => {
    expect(serializePastedText({ text: 'x' })).toBe('<pasted-text lines="1" chars="1">\nx\n</pasted-text>')
  })
})
