import { describe, expect, it } from 'bun:test'
import { render, screen } from '@testing-library/react'
import { Mark, Name } from '@/components/brand/Logo'
import { LOGO } from '@/lib/brand/logo-data'
import { wordmarkSvg } from '@/lib/brand/logo-svg'

const outlines = (svg: Element) => [...svg.querySelectorAll('path')].map((path) => path.getAttribute('d'))
const blue = (svg: Element) => [...svg.querySelectorAll('[fill="var(--logo-signal)"]')].map((path) => path.getAttribute('d'))

describe('Mark', () => {
  it('is a named image when titled, with the five generated lines', () => {
    render(<Mark size={40} title="OpenAgentd" />)
    const svg = screen.getByRole('img', { name: 'OpenAgentd' })
    expect(svg.getAttribute('width')).toBe('40')
    expect(LOGO.mark.lines).toHaveLength(5)
    expect(outlines(svg)).toEqual([...LOGO.mark.lines])
  })

  it('colours only the crossbar, the line running now', () => {
    const { container } = render(<Mark />)
    expect(blue(container)).toEqual([LOGO.mark.lines[LOGO.run]])
  })

  it('uses the drawing on whole pixels at 16 px', () => {
    const { container, rerender } = render(<Mark size={16} />)
    expect(outlines(container)).toEqual([...LOGO.mark.small])
    // A 16 px icon has 4 units to a pixel; the corners are the only fractions.
    for (const d of LOGO.mark.small) {
      const [, x, y] = /^M([\d.]+) ([\d.]+)/.exec(d) ?? []
      expect([(Number(x) - 1.5) % 4, Number(y) % 4]).toEqual([0, 0])
    }
    rerender(<Mark size={88} />)
    expect(outlines(container)).toEqual([...LOGO.mark.lines])
  })

  it('is decorative without a title', () => {
    const { container } = render(<Mark />)
    const svg = container.querySelector('svg')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(svg?.getAttribute('role')).toBeNull()
  })

  it('pulses the running line only when asked', () => {
    const { container, rerender } = render(<Mark />)
    expect(container.querySelector('.oa-mark-pulse')).toBeNull()
    rerender(<Mark pulse />)
    const pulsing = [...container.querySelectorAll('.oa-mark-pulse')].map((path) => path.getAttribute('d'))
    expect(pulsing).toEqual([LOGO.mark.lines[LOGO.run]])
  })
})

describe('Name', () => {
  it('sets the whole name in letters', () => {
    render(<Name title="OpenAgentd" />)
    const svg = screen.getByRole('img', { name: 'OpenAgentd' })
    expect(LOGO.letters).toHaveLength('OpenAgentd'.length)
    expect(outlines(svg)).toEqual([...LOGO.letters])
    expect(svg.getAttribute('viewBox')).toBe(LOGO.nameBox.join(' '))
  })
})

describe('wordmarkSvg', () => {
  it('draws the mark in place of the A and moves the letters after it', () => {
    const { container } = render(<div dangerouslySetInnerHTML={{ __html: wordmarkSvg({ title: 'OpenAgentd' }) }} />)
    const svg = screen.getByRole('img', { name: 'OpenAgentd' })
    const after = LOGO.letters.slice(LOGO.a + 1)
    expect('OpenAgentd'[LOGO.a]).toBe('A')
    expect(outlines(svg)).toEqual([...LOGO.letters.slice(0, LOGO.a), ...LOGO.wordmarkLines, ...after])
    expect(outlines(container.querySelector(`[transform="translate(${LOGO.shift} 0)"]`)!)).toEqual([...after])
    expect(outlines(svg).indexOf(container.querySelector('.oad-signal')!.getAttribute('d'))).toBe(LOGO.a + LOGO.run)
    expect(svg.getAttribute('viewBox')).toBe(LOGO.viewBox.join(' '))
  })
})
