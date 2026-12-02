/**
 * The macOS app keeps the system's own scroll bars on full panes, which
 * follow System Settings → General → "Show scroll bars" (DESIGN.md → Native
 * first). Any ``::-webkit-scrollbar`` style turns WebKit's native overlay bars
 * into custom ones, so the app's global thin bars must not reach the macOS
 * app. The one exception is ``scroll-y``, the small in-content boxes (tool
 * results, the palette, popovers): a classic system bar is too heavy there.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const fullCss = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const MAC_APP_EXCLUDED = ':where(html:not([data-platform="mac-overlay"]))'

/** The ``@utility scroll-y { … }`` block, nested braces included. */
function scrollYBlock(): string {
  const start = fullCss.indexOf('@utility scroll-y')
  if (start < 0) return ''
  let depth = 0
  for (let i = fullCss.indexOf('{', start); i < fullCss.length; i++) {
    if (fullCss[i] === '{') depth++
    else if (fullCss[i] === '}' && --depth === 0) return fullCss.slice(start, i + 1)
  }
  return ''
}

const css = fullCss.replace(scrollYBlock(), '')

/** Selectors of every rule that styles a visible scroll bar (not one that hides it). */
function scrollbarStylingSelectors(): string[] {
  const out: string[] = []
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [, selector, body] = match
    const styles = /::-webkit-scrollbar/.test(selector) || /scrollbar-(?:width|color)\s*:/.test(body)
    const hides = /display:\s*none|scrollbar-width:\s*none/.test(body)
    if (styles && !hides) out.push(selector.trim())
  }
  return out
}

describe('scroll bars', () => {
  it('styles them outside the macOS app only', () => {
    const selectors = scrollbarStylingSelectors()
    expect(selectors.length).toBeGreaterThan(0)
    for (const selector of selectors) {
      for (const part of selector.split(',')) expect([part.trim(), part.includes(MAC_APP_EXCLUDED)]).toEqual([part.trim(), true])
    }
  })

  it('gives scroll-y boxes the thin bar on every platform, up and down only', () => {
    const block = scrollYBlock()
    expect(block).not.toBe('')
    expect(block).not.toContain('mac-overlay')
    expect(block).toContain('overflow-x: hidden')
    expect(block).toContain('overflow-y: auto')
    expect(block).toContain('scrollbar-width: thin')
    expect(block).toMatch(/&::-webkit-scrollbar\s*\{[^}]*width:\s*5px/)
  })
})
