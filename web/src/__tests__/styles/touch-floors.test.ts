/**
 * Touch floors (plan principle 1): 36px for every button on a touch screen,
 * 44px for a primary button on a phone.
 */
import { describe, expect, it } from 'bun:test'
import { blockFrom, readSrc, stripComments } from '@/__tests__/helpers/rest/css'

const css = stripComments(readSrc('index.css'))
const block = (media: string) => blockFrom(css, css.indexOf(`@media ${media} {`))

describe('touch floors', () => {
  it('gives every button 36px on a touch screen', () => {
    expect(block('(pointer: coarse)')).toMatch(/\[data-slot="button"\]\s*\{\s*min-height: 36px;/)
  })

  it('gives a primary button 44px on a phone', () => {
    expect(block('(pointer: coarse) and (max-width: 767px)')).toMatch(/\[data-slot="button"\]\[data-variant="primary"\]\s*\{\s*min-height: 44px;/)
  })
})
