/**
 * Touch feedback (DESIGN.md → Motion, "Controls answer the press"): a finger
 * press shows the keycap wash on a control that has only a hover wash, and a
 * tapped prose link does not keep its hover look (touch has no hover).
 */
import { describe, expect, it } from 'bun:test'
import { blockFrom, readSrc, stripComments } from '@/__tests__/helpers/rest/css'

const css = stripComments(readSrc('index.css'))

describe('touch press feedback', () => {
  const base = blockFrom(css, css.indexOf('@layer base {'))
  const press = blockFrom(base, base.indexOf('@media (pointer: coarse) {'))

  it('washes a pressed control on touch, in the base layer so its own utilities win', () => {
    expect(press).toMatch(/:is\(button, \[role="button"\][^)]*\):active:not\(:disabled, \[aria-disabled="true"\]\)\s*\{\s*background-color: var\(--bg-key\);/)
  })
})

describe('prose links on touch', () => {
  it('hovers only where hover exists', () => {
    const hover = css.indexOf('.oa-prose a:hover')
    expect(hover).toBeGreaterThan(-1)
    const gate = css.lastIndexOf('@media (hover: hover) {', hover)
    expect(gate).toBeGreaterThan(-1)
    expect(blockFrom(css, gate)).toContain('.oa-prose a:hover')
  })
})
