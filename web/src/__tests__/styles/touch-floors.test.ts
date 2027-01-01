/**
 * Touch floors (plan principle 1): 36px for every button on a touch screen,
 * 44px for a primary button on a phone.
 */
import { describe, expect, it } from 'bun:test'
import { blockFrom, readSrc, stripComments } from '@/__tests__/helpers/rest/css'

const css = stripComments(readSrc('index.css'))
/** Every block for exactly `media`, joined: the query opens more than one (the base layer has its own). */
const block = (media: string) => {
  const open = `@media ${media} {`
  const blocks: string[] = []
  for (let at = css.indexOf(open); at >= 0; at = css.indexOf(open, at + open.length)) blocks.push(blockFrom(css, at))
  return blocks.join('\n')
}

describe('touch floors', () => {
  it('gives every button 36px on a touch screen', () => {
    expect(block('(pointer: coarse)')).toMatch(/\[data-slot="button"\]\s*\{\s*min-height: 36px;/)
  })

  it('gives a primary button 44px on a phone', () => {
    expect(block('(pointer: coarse) and (max-width: 767px)')).toMatch(/\[data-slot="button"\]\[data-variant="primary"\]\s*\{\s*min-height: 44px;/)
  })
})

describe('two button heights', () => {
  it('draws a button at 24px in a row and 32px everywhere else', () => {
    const sizes = [...readSrc('components/ui/button.tsx').matchAll(/^ {2}(?:'[\w-]+'|\w+): +'((?:min-)?h|size)-(\d+) /gm)].map((m) => Number(m[2]) * 4)
    expect([...new Set(sizes)].sort((a, b) => a - b)).toEqual([24, 32])
  })
})
