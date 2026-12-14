/**
 * The tray popup used to carry its own copy of the palette and its own
 * timings, and drifted from the app (its red was not the app's red). It now
 * imports styles/tokens.css; this keeps it there. Only the marked tray-only
 * block (the glass surface, shadows, and the meter tick's halo) may hold
 * raw colours.
 */
import { describe, expect, it } from 'bun:test'
import { offTokenLines as offTokenLinesIn, readSrc } from '@/__tests__/helpers/rest/css'

const CSS = readSrc('tray/tray.css')

/** Lines that write a colour or motion value instead of using a token. */
const offTokenLines = (css: string) => offTokenLinesIn(css, 'Tray')

describe('tray.css', () => {
  it('takes its palette and motion from styles/tokens.css', () => {
    expect(CSS).toContain('@import "../styles/tokens.css";')
    expect(offTokenLines(CSS)).toEqual([])
  })

  it('catches a raw colour, duration or easing written outside the tray-only block', () => {
    const bad = `${CSS}\n.x { color: #a71c24; transition: opacity 0.12s ease; }\n.y { transition-timing-function: cubic-bezier(0.16, 1, 0.3, 1); }`
    expect(offTokenLines(bad)).toEqual([
      '.x { color: #a71c24; transition: opacity 0.12s ease; }',
      '.y { transition-timing-function: cubic-bezier(0.16, 1, 0.3, 1); }',
    ])
  })

  // The solid state hues are 1.8–2.8:1 on paper: a warn percent, a status
  // dot and a meter fill take the -text tones, which read in both themes.
  it('draws state text, dots and meter fills in the -text tones, never the solid hues', () => {
    expect(CSS).not.toMatch(/var\(--color-(?:success|warning)\)/)
    expect(CSS).toMatch(/\.row-percent\[data-tone="warn"\]\s*\{\s*color:\s*var\(--accent-orange-text\);/)
  })

  // Colour marks a limit that needs attention: a bar in the normal state is neutral.
  it('draws a normal bar neutral and only warn and crit in colour', () => {
    const fill = /\n\.meter-fill\s*\{([^}]*)\}/.exec(CSS)![1]!
    expect(fill).not.toMatch(/green|success/)
    expect(CSS).not.toMatch(/\.meter-fill\[data-tone="ok"\]/)
    expect(CSS).toMatch(/\.meter-fill\[data-tone="warn"\]\s*\{\s*background:\s*var\(--accent-orange-text\);/)
  })

  // The glass is the app's paper at 94%, and shadows are tinted with ink as
  // the app's are (styles/tokens.css → --shadow-depth), never pure black.
  it('builds the glass from the page colour and casts warm shadows', () => {
    const tokens = readSrc('styles/tokens.css')
    const page = (theme: string) => {
      const hex = new RegExp(`:root\\.${theme}\\s*\\{[^}]*?--bg-page:\\s*#([0-9A-Fa-f]{6})`).exec(tokens)![1]!
      return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')
    }
    const glass = [...CSS.matchAll(/--tray-glass:\s*rgba\(([\d, ]+), 0\.94\);/g)].map((m) => m[1])
    expect(glass).toEqual([page('light'), page('dark')])
    expect(CSS).not.toMatch(/rgba\(0, 0, 0,/)
  })
})
