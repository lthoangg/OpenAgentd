import { describe, expect, it } from 'bun:test'

import { OUTPUT_HIGHLIGHT_MAX_CHARS, sliceTokens, tokenizeOutput, type OutputToken } from '@/utils/output-highlight'

const coloured = (tokens: Array<OutputToken>) => tokens.filter((t) => t.kind).map((t) => [t.kind, t.value])
const joined = (tokens: Array<OutputToken>) => tokens.map((t) => t.value).join('')

describe('tokenizeOutput', () => {
  it('gives back the input exactly', () => {
    const text = 'running 3 tests\ntest a ... ok\n\nerror: boom\n'
    expect(joined(tokenizeOutput(text))).toBe(text)
  })

  it('colours error, warning and pass words', () => {
    expect(coloured(tokenizeOutput('test a ... ok\ntest b ... FAILED\nwarning: unused\nerror[E0425]: no\nPASS src/a.test.ts'))).toEqual([
      ['ok', 'ok'],
      ['error', 'FAILED'],
      ['warn', 'warning'],
      ['error', 'error'],
      ['ok', 'PASS'],
    ])
  })

  it('leaves prose plain, apostrophes and shell words included', () => {
    const tokens = tokenizeOutput("if the job don't stop, try again for a while in here")
    expect(coloured(tokens)).toEqual([])
  })

  it('keeps a lowercase "pass" plain', () => {
    expect(coloured(tokenizeOutput('pass the flag'))).toEqual([])
  })

  it('leaves a count of zero plain', () => {
    expect(coloured(tokenizeOutput('5 passed; 0 failed; 0 warnings'))).toEqual([
      ['number', '5'],
      ['ok', 'passed'],
    ])
  })

  it('colours numbers and durations, not digits inside words', () => {
    expect(coloured(tokenizeOutput('finished in 2.41s at 98% (sha 3f2a9c, v2)'))).toEqual([
      ['number', '2.41s'],
      ['number', '98%'],
    ])
  })

  it('leaves numbers in paths and versions plain', () => {
    expect(coloured(tokenizeOutput('Output: /a/commands/3.log, bun 1.4.0, x-2 (7)'))).toEqual([['number', '7']])
  })

  it('colours a unified diff by line', () => {
    const text = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n fn main() {\n-    run();\n+    run_all();'
    expect(coloured(tokenizeOutput(text))).toEqual([
      ['meta', '--- a/x'],
      ['meta', '+++ b/x'],
      ['meta', '@@ -1,2 +1,2 @@'],
      ['del', '-    run();'],
      ['add', '+    run_all();'],
    ])
  })

  it('leaves list dashes alone when the output is not a diff', () => {
    expect(coloured(tokenizeOutput('- first item\n+ second'))).toEqual([])
  })

  it('leaves very long output plain', () => {
    const text = 'error '.repeat(OUTPUT_HIGHLIGHT_MAX_CHARS / 6 + 1)
    expect(tokenizeOutput(text)).toEqual([{ value: text }])
  })
})

describe('sliceTokens', () => {
  const text = 'error: in src/a.ts at 12ms'
  const tokens = tokenizeOutput(text)

  it('cuts tokens at both ends', () => {
    expect(sliceTokens(tokens, 2, 10)).toEqual([{ kind: 'error', value: 'ror' }, { value: ': in ' }])
  })

  it('covers the whole text when asked', () => {
    expect(joined(sliceTokens(tokens, 0, text.length))).toBe(text)
  })

  it('gives the tail', () => {
    expect(sliceTokens(tokens, 22, text.length)).toEqual([{ kind: 'number', value: '12ms' }])
  })
})
