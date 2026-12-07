/**
 * The popup's buttons were 22–24px, with a 11px underlined "Retry". Every
 * control is at least 28px high now, and the text is 12px.
 */
import { describe, expect, it } from 'bun:test'
import { pxOf, readSrc } from '@/__tests__/helpers/rest/css'

const CSS = readSrc('tray/tray.css')
const px = (selector: string, property: string) => pxOf(CSS, selector, property)

describe('tray.css targets and text', () => {
  it('makes every button at least 28px', () => {
    expect(px('.icon-btn', 'width')).toBeGreaterThanOrEqual(28)
    expect(px('.icon-btn', 'height')).toBeGreaterThanOrEqual(28)
    expect(px('.small-btn', 'height')).toBeGreaterThanOrEqual(28)
    expect(px('.picker-trigger', 'height')).toBeGreaterThanOrEqual(28)
    expect(px('.action', 'height')).toBeGreaterThanOrEqual(28)
  })

  it('has no text-only underlined link for Retry', () => {
    expect(CSS).not.toContain('.link-btn')
    expect(CSS).not.toContain('text-decoration: underline')
  })

  it('keeps its text at 12px or 11px, never below', () => {
    const sizes = [...CSS.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => Number(m[1]))
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11)
    expect(px('.status', 'font-size')).toBe(12)
  })
})
