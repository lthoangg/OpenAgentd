/**
 * With "reduce transparency" on, frosted surfaces turn opaque and drop their
 * blur (the `reduce-transparency:` variant in index.css).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { FileLightbox } from '@/components/FileLightbox'

afterEach(cleanup)

describe('reduced transparency', () => {
  it('defines the variant on the OS preference', () => {
    const css = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8')
    expect(css).toContain('@custom-variant reduce-transparency (@media (prefers-reduced-transparency: reduce));')
  })

  it('opens a picture on a solid dark page, its controls plain', () => {
    const items = [
      { type: 'image' as const, src: '/a.png', name: 'a.png' },
      { type: 'image' as const, src: '/b.png', name: 'b.png' },
    ]
    render(<FileLightbox items={items} index={0} isOpen onClose={() => {}} />)

    const stage = screen.getByRole('dialog')
    expect(stage.className.split(' ')).toEqual(expect.arrayContaining(['dark', 'bg-(--bg-page)']))
    // Nothing shows through, so no control brings a tile or a blur of its own.
    expect(stage.querySelector('[class*="shadow-"], [class*="backdrop-blur"]')).toBeNull()
    expect(screen.getByText('1 / 2')).toBeTruthy()
  })
})
