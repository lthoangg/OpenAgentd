/**
 * Markdown in answers (`.oa-prose`, index.css). Tailwind's preflight strips
 * every heading to body text, so each level needs a rule of its own; happy-dom
 * does not apply the stylesheet, so this guards the rules themselves.
 */
import { describe, expect, it } from 'bun:test'
import { readSrc } from '@/__tests__/helpers/rest/css'

const css = readSrc('index.css').replace(/\/\*[\s\S]*?\*\//g, '')

/** Every declaration block whose selector list has `selector` as one item
 *  (so `.tool-desc .oa-prose h3`, a different surface, does not count). */
function rulesFor(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const found = css.match(new RegExp(`(^|[{}])\\s*(?:[^{},]*,\\s*)*${escaped}\\s*(,[^{}]*)?\\{[^}]*\\}`, 'g')) ?? []
  return found.join('\n')
}

describe('answer headings', () => {
  it('makes every level semibold and keeps it closer to its text than to what came before', () => {
    expect(rulesFor('.oa-prose :is(h1, h2, h3, h4, h5, h6)')).toMatch(/font-weight:\s*600/)
    expect(rulesFor('.oa-prose > * + :is(h1, h2)')).toMatch(/margin-top:\s*32px/)
    expect(css).toMatch(/\.oa-prose > \* \+ :is\(h3, h4, h5, h6, hr\),[^{}]*\{\s*margin-top:\s*24px/)
    expect(rulesFor('.oa-prose > :is(h1, h2, h3, h4, h5, h6) + *')).toMatch(/margin-top:\s*8px/)
  })

  it('sets three sizes apart, in whole pixels', () => {
    for (const size of ['h1 { font-size: round(1.333em, 1px)', 'h2 { font-size: round(1.133em, 1px)']) expect(css).toContain(`.oa-prose ${size}`)
  })

  it('never draws a heading fainter than the text under it', () => {
    expect(rulesFor('.oa-prose :is(h1, h2, h3, h4, h5, h6)')).not.toMatch(/color:/)
  })
})

describe('code in a reply', () => {
  it('draws every character as written', () => {
    expect(css).toMatch(/:where\(\.font-mono, code, pre, kbd\)\s*\{\s*font-variant-ligatures:\s*none/)
  })

  it('puts no box behind inline code', () => {
    expect(rulesFor('.oa-prose code')).not.toMatch(/background|padding|border/)
  })
})
