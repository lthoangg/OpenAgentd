import { describe, expect, it } from 'bun:test'

import { appendOutput, collapseCarriageReturns } from '@/utils/command-output-text'

describe('collapseCarriageReturns', () => {
  it('keeps only what a progress line was last redrawn to', () => {
    expect(collapseCarriageReturns('start\n10%\r50%\r100%\ndone')).toBe('start\n100%\ndone')
  })

  it('treats a CRLF ending as a plain line end', () => {
    expect(collapseCarriageReturns('a\r\nb\r\n')).toBe('a\nb\n')
  })

  it('leaves text without carriage returns alone', () => {
    const text = 'one\ntwo\n'
    expect(collapseCarriageReturns(text)).toBe(text)
  })
})

describe('appendOutput', () => {
  it('adds a piece while under the limit', () => {
    expect(appendOutput('a\n', 'b\n', 10)).toEqual({ text: 'a\nb\n', dropped: false })
  })

  it('drops the oldest lines past the limit, from a line start', () => {
    expect(appendOutput('aaaa\nbbbb\n', 'cccc\n', 8)).toEqual({ text: 'cccc\n', dropped: true })
  })
})
