/**
 * Reduced motion snaps changes; it must not give every element a
 * transition. An element that declares none has `transition-property: all`,
 * so any non-zero duration there (the common 0.01ms reset) turned every
 * style change into a transition, inherited visibility included: a popover
 * shown and then focused (the run picker's search) still read as hidden to
 * WebKit, and the focus was dropped.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const css = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8')

function reducedMotionReset(): string {
  const match = css.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{([^}]*)\}/)
  return match?.[1] ?? ''
}

describe('prefers-reduced-motion reset (index.css)', () => {
  it('turns transitions off rather than shortening them for every element', () => {
    const reset = reducedMotionReset()
    expect(reset).toContain('transition-duration: 0s !important;')
    expect(reset).not.toMatch(/transition-duration:\s*0\.01ms/)
  })

  it('still ends animations at once', () => {
    expect(reducedMotionReset()).toContain('animation-duration: 0.01ms !important;')
  })
})

/** The body of the first rule for ``selector`` in ``source``. */
function ruleBody(source: string, selector: string): string {
  const at = source.indexOf(`${selector} {`)
  if (at < 0) return ''
  const open = source.indexOf('{', at)
  return source.slice(open + 1, source.indexOf('}', open))
}

/** The reduced-motion block that holds the global reset, whole. */
function reducedMotionBlock(): string {
  const start = css.search(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,/)
  let depth = 0
  for (let i = css.indexOf('{', start); i < css.length; i++) {
    if (css[i] === '{') depth++
    if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1)
  }
  return ''
}

// Plan constraint (Motion): the redesign's surfaces move by the tokens, and
// under reduced motion drop all movement but keep a ``fast`` opacity fade.
// A stage panel moves by its column's width (ResizableAside), so outside
// reduced motion ``data-stage-slide`` adds nothing.
describe('stage motion (index.css)', () => {
  it('neither fades nor nudges a stage panel with motion on: its edge carries it', () => {
    const outside = css.replace(reducedMotionBlock(), '')
    expect(outside).not.toContain('[data-stage-slide')
  })

  it('drops the strip in and lifts it out at base on ease-out, the curve its row folds on', () => {
    expect(ruleBody(css, '[data-stage-drop="in"]')).toContain('animation: oa-stage-drop var(--motion-base) var(--ease-out) backwards;')
    // Its own keyframes: the in animation reversed would not restart (same
    // name), and the strip vanished at once.
    expect(ruleBody(css, '[data-stage-drop="out"]')).toContain('animation: oa-stage-lift var(--motion-base) var(--ease-out) forwards;')
    expect(css).toMatch(/@keyframes oa-stage-drop \{\s*from \{ opacity: 0; translate: 0 -100%; \}/)
    expect(css).toMatch(/@keyframes oa-stage-lift \{\s*to \{ opacity: 0; translate: 0 -100%; \}/)
  })

  it('fades a surface that takes another\'s place in at fast', () => {
    expect(ruleBody(css, '.oa-stage-fade')).toContain('animation: oa-fade-in var(--motion-fast) var(--ease-out) backwards;')
    expect(ruleBody(css, '[data-stage-swap="in"] > *')).toContain('animation: oa-fade-in var(--motion-fast) var(--ease-out) backwards;')
    expect(ruleBody(css, '[data-stage-swap="out"]')).toContain('animation: oa-fade-in var(--motion-fast) var(--ease-in-out) reverse forwards;')
  })

  it('keeps only a fast opacity fade under reduced motion, next to the global reset', () => {
    const block = reducedMotionBlock()
    const slide = ruleBody(block, '[data-stage-slide]')
    expect(slide).toContain('transition-property: opacity !important;')
    expect(slide).toContain('transition-duration: var(--motion-fast) !important;')
    expect(ruleBody(block, '[data-stage-slide="out"]')).toContain('opacity: 0;')
    expect(ruleBody(block, '[data-stage-swap="out"]')).toContain('animation-duration: var(--motion-fast) !important;')
    const drop = ruleBody(block, '[data-stage-drop]')
    expect(drop).toContain('animation-name: oa-fade-in !important;')
    expect(drop).toContain('animation-duration: var(--motion-fast) !important;')
    expect(ruleBody(block, '[data-stage-drop="out"]')).toContain('animation-name: oa-stage-fade-out !important;')
  })
})
