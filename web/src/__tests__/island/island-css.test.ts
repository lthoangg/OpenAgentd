/**
 * The island takes its palette and motion from styles/tokens.css, like the
 * tray popup. Only the marked island-only block (the notch black, the row
 * washes, the spinner track) may hold raw colours.
 */
import { describe, expect, it } from 'bun:test'
import { offTokenLines as offTokenLinesIn, readSrc } from '@/__tests__/helpers/rest/css'

const CSS = readSrc('island/island.css')
const offTokenLines = (css: string) => offTokenLinesIn(css, 'Island')

describe('island.css', () => {
  it('takes its palette and motion from styles/tokens.css', () => {
    expect(CSS).toContain('@import "../styles/tokens.css";')
    expect(offTokenLines(CSS)).toEqual([])
  })

  it('has a reduced-motion fallback', () => {
    expect(CSS).toContain('@media (prefers-reduced-motion: reduce)')
  })

  // A filter animates on a repainted layer per row; the entrances use opacity
  // and a transform only, which the compositor runs.
  it('animates no blur on a label swap or a list row', () => {
    for (const name of ['island-swap-in', 'island-row-in']) {
      const keyframes = CSS.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?)\\n\\}`))?.[1] ?? ''
      expect(keyframes).toContain('opacity: 0')
      expect(keyframes).toContain('transform:')
      expect(keyframes).not.toContain('filter')
    }
    expect(CSS).not.toMatch(/filter:\s*blur\(/)
  })
})
