import { describe, expect, it } from 'bun:test'
import { HEADLINE_MAX, turnHeadline } from '@/utils/turn-headline'

describe('turnHeadline', () => {
  it('takes the first sentence of the final answer', () => {
    expect(turnHeadline('Totals and tax now round to cents. Money is integer cents in `cart/total.ts`.')).toBe('Totals and tax now round to cents.')
  })

  it('reads plain words through Markdown marks', () => {
    expect(turnHeadline('## Done\n\nThe **rate limiter** now returns `429`.')).toBe('Done')
    expect(turnHeadline('The [docs](https://x.dev) are updated! More below.')).toBe('The docs are updated!')
  })

  it('does not end a sentence inside a number', () => {
    expect(turnHeadline('Upgraded to React 19.1 and fixed the tests. Next, the build.')).toBe('Upgraded to React 19.1 and fixed the tests.')
  })

  it('cuts a long first sentence at 90 characters, on a word, and marks the cut', () => {
    const long = 'Prices were summed as floating point numbers and only rounded for display, which made the cart total drift by fractions of a cent'
    const headline = turnHeadline(long)!
    expect(headline.length).toBeLessThanOrEqual(HEADLINE_MAX)
    expect(headline.endsWith('…')).toBe(true)
    expect(long.startsWith(headline.slice(0, -1))).toBe(true)
    expect(headline.slice(0, -1).endsWith(' ')).toBe(false)
  })

  it('keeps a sentence of exactly 90 characters whole', () => {
    const exact = `${'a'.repeat(89)}.`
    expect(turnHeadline(exact)).toBe(exact)
  })

  it('is nothing for an empty answer', () => {
    expect(turnHeadline('')).toBeNull()
    expect(turnHeadline('   \n\n ')).toBeNull()
  })
})
