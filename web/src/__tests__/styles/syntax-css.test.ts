/**
 * Highlighted code (`.th-*` rules in index.css). The highlighter emits no
 * class for a TS, Rust or Python variable, so a "variable" colour only ever
 * painted diff deletions, meta lines and inline code red, which read as
 * errors. Each of those takes the token that means what it shows.
 */
import { describe, expect, it } from 'bun:test'
import { readSrc, stripComments } from '@/__tests__/helpers/rest/css'

const css = stripComments(readSrc('index.css'))
const tokens = readSrc('styles/tokens.css')

/** The colour token a `.th-*` class is painted with. */
function colourOf(cls: string): string | undefined {
  for (const m of css.matchAll(/((?:\.th-[\w-]+\s*,\s*)*\.th-[\w-]+)\s*\{([^}]*)\}/g)) {
    const classes = m[1].split(',').map((s) => s.trim())
    if (classes.includes(`.th-${cls}`)) return m[2].match(/color:\s*var\((--[\w-]+)\)/)?.[1]
  }
  return undefined
}

describe('syntax colours (index.css)', () => {
  it('paints a deleted diff line in the diff red, as the diff view does', () => {
    expect(colourOf('deleted')).toBe('--color-diff-del-text')
  })

  it('sets meta lines and inline code in the second ink, not an error red', () => {
    expect(colourOf('meta')).toBe('--color-text-2')
    expect(colourOf('code-inline')).toBe('--color-text-2')
  })

  it('keeps variables in the function colour', () => {
    expect(colourOf('variable')).toBe('--color-syn-function')
  })

  it('has no variable colour token left to misuse', () => {
    expect({ indexCss: css.includes('--color-syn-variable'), tokens: tokens.includes('--color-syn-variable') })
      .toEqual({ indexCss: false, tokens: false })
  })
})
